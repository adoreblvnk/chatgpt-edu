import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import test from "node:test";
import {
  isAuthenticatedSessionPayload,
  type ChatRunner,
  type TurnOptions,
} from "../src/browser.ts";
import { ChatGptV1SseParser } from "../src/chatgpt-sse.ts";
import { resolveNodeBinary } from "../src/config.ts";
import { getApiKey } from "../src/oauth.ts";
import {
  ConversationTracker,
  formatConversationPrompt,
  normalizeMessages,
} from "../src/prompt.ts";
import { createBridgeServer } from "../src/server.ts";

test("normalizeMessages extracts string and multi-part text blocks", () => {
  const result = normalizeMessages([
    { role: "system", content: "Be concise." },
    {
      role: "user",
      content: [
        { type: "text", text: "First line" },
        { type: "image_url", text: undefined },
        { type: "text", text: "Second line" },
      ],
    },
    { role: "user", content: "   " },
  ]);

  assert.deepEqual(result, [
    { role: "system", text: "Be concise." },
    { role: "user", text: "First line\nSecond line" },
  ]);
});

test("ConversationTracker continues matching chat prefix and resets on divergence", () => {
  const tracker = new ConversationTracker();

  const turn1 = tracker.prepare("gpt-6", [
    { role: "system", content: "Answer briefly." },
    { role: "user", content: "Hello" },
  ]);
  assert.equal(turn1.resetChat, true);
  assert.match(turn1.prompt, /\[Instructions\]\nAnswer briefly\./);
  assert.match(turn1.prompt, /\[User\]\nHello/);

  tracker.commit("gpt-6", turn1.normalized, "Hi there!");

  const turn2 = tracker.prepare("gpt-6", [
    { role: "system", content: "Answer briefly." },
    { role: "user", content: "Hello" },
    { role: "assistant", content: "Hi there!" },
    { role: "user", content: "How are you?" },
  ]);
  assert.equal(turn2.resetChat, false);
  assert.equal(turn2.prompt, "How are you?");

  const switched = tracker.prepare("gpt-5.6-sol", [
    { role: "system", content: "Answer briefly." },
    { role: "user", content: "Hello" },
    { role: "assistant", content: "Hi there!" },
    { role: "user", content: "How are you?" },
  ]);
  assert.equal(switched.resetChat, true);
  assert.match(switched.prompt, /\[Assistant\]\nHi there!/);

  const forcedFull = tracker.prepare(
    "gpt-6",
    [
      { role: "system", content: "Answer briefly." },
      { role: "user", content: "Hello" },
      { role: "assistant", content: "Hi there!" },
      { role: "user", content: "How are you?" },
    ],
    { forceFullPrompt: true }
  );
  assert.equal(forcedFull.resetChat, true);
  assert.match(forcedFull.prompt, /\[Assistant\]\nHi there!/);
});

test("formatConversationPrompt returns single user message verbatim", () => {
  assert.equal(
    formatConversationPrompt([{ role: "user", text: "Explain SQLite WAL" }]),
    "Explain SQLite WAL"
  );
});

test("HTTP server serves /v1/models and streams /v1/chat/completions", async () => {
  const calls: TurnOptions[] = [];
  const fakeRunner: ChatRunner = {
    isBusy: () => false,
    isReady: () => true,
    async runTurn(opts: TurnOptions): Promise<string> {
      calls.push(opts);
      opts.onDelta("Hello ");
      opts.onDelta("world");
      return "Hello world";
    },
    async close(): Promise<void> {},
  };

  const server = createBridgeServer({ runner: fakeRunner });
  const listening = Promise.withResolvers<void>();
  server.listen(0, "127.0.0.1", () => listening.resolve());
  await listening.promise;
  const addr = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const modelsRes = await fetch(`${baseUrl}/v1/models`);
    assert.equal(modelsRes.status, 200);
    const modelsJson = (await modelsRes.json()) as {
      data: Array<{ id: string }>;
    };
    assert.deepEqual(
      modelsJson.data.map((m) => m.id),
      ["gpt-6", "gpt-5.6-sol"]
    );

    const streamRes = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "gpt-6",
        stream: true,
        messages: [{ role: "user", content: "Say hi" }],
      }),
    });
    assert.equal(streamRes.status, 200);
    const sseText = await streamRes.text();
    assert.match(sseText, /"content":"Hello "/);
    assert.match(sseText, /"content":"world"/);
    assert.match(sseText, /"finish_reason":"stop"/);
    assert.match(sseText, /data: \[DONE\]/);

    const jsonRes = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "gpt-6",
        stream: false,
        messages: [
          { role: "user", content: "Say hi" },
          { role: "assistant", content: "Hello world" },
          { role: "user", content: "Again" },
        ],
      }),
    });
    assert.equal(jsonRes.status, 200);
    const jsonBody = (await jsonRes.json()) as {
      choices: Array<{ message: { content: string } }>;
    };
    assert.equal(jsonBody.choices[0].message.content, "Hello world");
    assert.equal(calls.length, 2);
    assert.equal(calls[0].resetChat, true);
    assert.equal(calls[1].resetChat, false);
    assert.equal(calls[1].prompt, "Again");
  } finally {
    const closed = Promise.withResolvers<void>();
    server.close(() => closed.resolve());
    await closed.promise;
  }
});

test("ChatGptV1SseParser streams v1 deltas and ignores hidden system/context messages", () => {
  const deltas: string[] = [];
  let doneText = "";
  const parser = new ChatGptV1SseParser({
    onDelta: (d) => deltas.push(d),
    onComplete: (t) => {
      doneText = t;
    },
    onError: (e) => {
      throw e;
    },
  });

  parser.pushChunk(
    'event: delta_encoding\ndata: "v1"\n\n' +
      'event: delta\ndata: {"v":{"message":{"author":{"role":"assistant"},"content":{"content_type":"model_editable_context"},"metadata":{"is_visually_hidden_from_conversation":true}}}}\n\n' +
      'event: delta\ndata: {"v":{"message":{"author":{"role":"assistant"},"content":{"content_type":"text","parts":[""]},"metadata":{"is_visually_hidden_from_conversation":true},"channel":"final"}}}\n\n' +
      'event: delta\ndata: {"o":"patch","v":[{"p":"/message/content/parts/0","o":"append","v":"Hello"},{"p":"/message/metadata/is_visually_hidden_from_conversation","o":"remove"}]}\n\n' +
      'event: delta\ndata: {"v":" world"}\n\n' +
      'event: delta\ndata: {"v":[{"p":"/message/content/parts/0","o":"append","v":"!"},{"p":"/message/end_turn","o":"replace","v":true}]}\n\n' +
      'data: {"type":"message_stream_complete"}\n\n'
  );

  assert.deepEqual(deltas, ["Hello", " world", "!"]);
  assert.equal(doneText, "Hello world!");
});

test("HTTP server handles POST /shutdown and idleTimeoutMs", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let shutdownCalls = 0;
  const shutdownSignal = Promise.withResolvers<void>();
  const fakeRunner: ChatRunner = {
    isBusy: () => false,
    isReady: () => true,
    async runTurn(): Promise<string> {
      return "ok";
    },
    async close(): Promise<void> {},
  };

  const server = createBridgeServer({
    runner: fakeRunner,
    idleTimeoutMs: 60000,
    onShutdown: () => {
      shutdownCalls++;
      shutdownSignal.resolve();
    },
  });
  const listening = Promise.withResolvers<void>();
  server.listen(0, "127.0.0.1", () => listening.resolve());
  await listening.promise;
  const addr = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    t.mock.timers.tick(60000);
    assert.equal(shutdownCalls, 1);

    const res = await fetch(`${baseUrl}/shutdown`, { method: "POST" });
    assert.equal(res.status, 200);
    t.mock.timers.tick(20);
    await shutdownSignal.promise;
    assert.equal(shutdownCalls, 2);
  } finally {
    const closed = Promise.withResolvers<void>();
    server.close(() => closed.resolve());
    await closed.promise;
  }
});

test("resolveNodeBinary and oauth getApiKey return valid values", () => {
  const nodeBin = resolveNodeBinary();
  assert.ok(nodeBin.length > 0);
  assert.equal(
    getApiKey({
      access: "chatgpt-edu-session",
      refresh: "chatgpt-edu-session",
      expires: Date.now() + 1000,
    }),
    "chatgpt-edu-session"
  );
});

test("isAuthenticatedSessionPayload distinguishes logged-in vs logged-out session payloads", () => {
  assert.equal(isAuthenticatedSessionPayload(null), false);
  assert.equal(isAuthenticatedSessionPayload({}), false);
  assert.equal(isAuthenticatedSessionPayload({ accessToken: "" }), false);
  assert.equal(
    isAuthenticatedSessionPayload({ accessToken: "eyJ..." }),
    true
  );
  assert.equal(
    isAuthenticatedSessionPayload({ user: { email: "u@u.nus.edu" } }),
    true
  );
});
