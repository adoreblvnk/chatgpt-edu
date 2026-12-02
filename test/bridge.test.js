import assert from "node:assert/strict";
import test from "node:test";
import { isAuthenticatedSessionPayload, } from "../src/browser.js";
import { ChatGptV1SseParser } from "../src/chatgpt-sse.js";
import { formatConversationPrompt, normalizeMessages, } from "../src/prompt.js";
import { createBridgeServer } from "../src/server.js";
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
test("formatConversationPrompt returns single user message verbatim", () => {
    assert.equal(formatConversationPrompt([{ role: "user", text: "Explain SQLite WAL" }]), "Explain SQLite WAL");
});
test("HTTP server streams /v1/chat/completions and rejects non-streaming requests", async () => {
    const calls = [];
    const fakeRunner = {
        isBusy: () => false,
        isReady: () => true,
        async runTurn(opts) {
            calls.push(opts);
            opts.onDelta("Hello ");
            opts.onDelta("world");
            return "Hello world";
        },
        async close() { },
    };
    const server = createBridgeServer({ runner: fakeRunner });
    const listening = Promise.withResolvers();
    server.listen(0, "127.0.0.1", () => listening.resolve());
    await listening.promise;
    const addr = server.address();
    const baseUrl = `http://127.0.0.1:${addr.port}`;
    try {
        const modelsRes = await fetch(`${baseUrl}/v1/models`);
        assert.equal(modelsRes.status, 404);
        const nonStreamRes = await fetch(`${baseUrl}/v1/chat/completions`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                model: "gpt-6",
                stream: false,
                messages: [{ role: "user", content: "Say hi" }],
            }),
        });
        assert.equal(nonStreamRes.status, 400);
        const streamRes = await fetch(`${baseUrl}/v1/chat/completions`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                model: "gpt-6",
                stream: true,
                messages: [
                    { role: "user", content: "Say hi" },
                    { role: "assistant", content: "Hello world" },
                    { role: "user", content: "Again" },
                ],
            }),
        });
        assert.equal(streamRes.status, 200);
        const sseText = await streamRes.text();
        assert.match(sseText, /"content":"Hello "/);
        assert.match(sseText, /"content":"world"/);
        assert.match(sseText, /"finish_reason":"stop"/);
        assert.match(sseText, /data: \[DONE\]/);
        assert.equal(calls.length, 1);
        assert.match(calls[0].prompt, /\[Assistant\]\nHello world/);
        assert.match(calls[0].prompt, /\[User\]\nAgain/);
    }
    finally {
        const closed = Promise.withResolvers();
        server.close(() => closed.resolve());
        await closed.promise;
    }
});
test("ChatGptV1SseParser streams v1 deltas and ignores hidden system/context messages", () => {
    const deltas = [];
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
    parser.pushChunk('event: delta_encoding\ndata: "v1"\n\n' +
        'event: delta\ndata: {"v":{"message":{"author":{"role":"assistant"},"content":{"content_type":"model_editable_context"},"metadata":{"is_visually_hidden_from_conversation":true}}}}\n\n' +
        'event: delta\ndata: {"v":{"message":{"author":{"role":"assistant"},"content":{"content_type":"text","parts":[""]},"metadata":{"is_visually_hidden_from_conversation":true},"channel":"final"}}}\n\n' +
        'event: delta\ndata: {"o":"patch","v":[{"p":"/message/content/parts/0","o":"append","v":"Hello"},{"p":"/message/metadata/is_visually_hidden_from_conversation","o":"remove"}]}\n\n' +
        'event: delta\ndata: {"v":" world"}\n\n' +
        'event: delta\ndata: {"v":[{"p":"/message/content/parts/0","o":"append","v":"!"},{"p":"/message/end_turn","o":"replace","v":true}]}\n\n' +
        'data: {"type":"message_stream_complete"}\n\n');
    assert.deepEqual(deltas, ["Hello", " world", "!"]);
    assert.equal(doneText, "Hello world!");
});
test("HTTP server handles POST /shutdown and idleTimeoutMs", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    let shutdownCalls = 0;
    const shutdownSignal = Promise.withResolvers();
    const fakeRunner = {
        isBusy: () => false,
        isReady: () => true,
        async runTurn() {
            return "ok";
        },
        async close() { },
    };
    const server = createBridgeServer({
        runner: fakeRunner,
        idleTimeoutMs: 60000,
        onShutdown: () => {
            shutdownCalls++;
            shutdownSignal.resolve();
        },
    });
    const listening = Promise.withResolvers();
    server.listen(0, "127.0.0.1", () => listening.resolve());
    await listening.promise;
    const addr = server.address();
    const baseUrl = `http://127.0.0.1:${addr.port}`;
    try {
        t.mock.timers.tick(60000);
        assert.equal(shutdownCalls, 1);
        const res = await fetch(`${baseUrl}/shutdown`, { method: "POST" });
        assert.equal(res.status, 200);
        t.mock.timers.tick(20);
        await shutdownSignal.promise;
        assert.equal(shutdownCalls, 2);
    }
    finally {
        const closed = Promise.withResolvers();
        server.close(() => closed.resolve());
        await closed.promise;
    }
});
test("isAuthenticatedSessionPayload distinguishes logged-in vs logged-out session payloads", () => {
    assert.equal(isAuthenticatedSessionPayload(null), false);
    assert.equal(isAuthenticatedSessionPayload({}), false);
    assert.equal(isAuthenticatedSessionPayload({ accessToken: "" }), false);
    assert.equal(isAuthenticatedSessionPayload({ accessToken: "eyJ..." }), true);
    assert.equal(isAuthenticatedSessionPayload({ user: { email: "u@u.nus.edu" } }), true);
});
