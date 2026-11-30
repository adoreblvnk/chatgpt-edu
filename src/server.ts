import crypto from "node:crypto";
import http from "node:http";
import { type ChatRunner } from "./browser.ts";
import {
  DEFAULT_MODELS,
  resolveModelSpec,
  type ModelSpec,
} from "./config.ts";
import { ConversationTracker, type ChatMessage } from "./prompt.ts";
import {
  SSE_DONE,
  formatChatCompletionChunk,
  formatChatCompletionResponse,
  formatModelsResponse,
} from "./sse.ts";

interface ChatCompletionsBody {
  model?: string;
  messages?: ChatMessage[];
  stream?: boolean;
}

export interface BridgeServerOptions {
  runner: ChatRunner;
  models?: ModelSpec[];
  forceFullPrompt?: boolean;
  idleTimeoutMs?: number;
  onShutdown?: () => void;
}

export function createBridgeServer(opts: BridgeServerOptions): http.Server {
  const models = opts.models ?? DEFAULT_MODELS;
  const tracker = new ConversationTracker();
  let idleTimer: NodeJS.Timeout | null = null;

  const clearIdleTimer = () => {
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
  };

  const scheduleIdleShutdown = () => {
    clearIdleTimer();
    if (!opts.idleTimeoutMs || opts.idleTimeoutMs <= 0 || !opts.onShutdown) {
      return;
    }
    idleTimer = setTimeout(() => {
      console.log(
        `[chatgpt-edu] idle timeout (${Math.round(opts.idleTimeoutMs! / 1000)}s) reached; shutting down`
      );
      opts.onShutdown?.();
    }, opts.idleTimeoutMs);
    idleTimer.unref();
  };

  scheduleIdleShutdown();

  const server = http.createServer(async (req, res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Headers", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");

    if (req.method === "OPTIONS") {
      res.writeHead(204).end();
      return;
    }

    const url = new URL(
      req.url || "/",
      `http://${req.headers.host || "127.0.0.1"}`
    );

    if (req.method === "GET" && url.pathname === "/health") {
      res.writeHead(200, { "Content-Type": "application/json" }).end(
        JSON.stringify({
          ok: true,
          ready: opts.runner.isReady(),
          busy: opts.runner.isBusy(),
        })
      );
      return;
    }

    if (req.method === "POST" && url.pathname === "/shutdown") {
      clearIdleTimer();
      res
        .writeHead(200, { "Content-Type": "application/json" })
        .end(JSON.stringify({ ok: true }));
      setTimeout(() => opts.onShutdown?.(), 20).unref();
      return;
    }

    if (
      req.method === "GET" &&
      (url.pathname === "/v1/models" || url.pathname === "/models")
    ) {
      res
        .writeHead(200, { "Content-Type": "application/json" })
        .end(formatModelsResponse(models));
      return;
    }

    if (
      req.method === "POST" &&
      (url.pathname === "/v1/chat/completions" ||
        url.pathname === "/chat/completions")
    ) {
      clearIdleTimer();
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }

      let body: ChatCompletionsBody;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        res
          .writeHead(400, { "Content-Type": "application/json" })
          .end(JSON.stringify({ error: { message: "Invalid JSON body" } }));
        return;
      }

      if (!Array.isArray(body.messages) || body.messages.length === 0) {
        res
          .writeHead(400, { "Content-Type": "application/json" })
          .end(
            JSON.stringify({
              error: { message: "messages must be a non-empty array" },
            })
          );
        return;
      }

      const modelSpec = resolveModelSpec(body.model);
      const prepared = tracker.prepare(modelSpec.id, body.messages, {
        forceFullPrompt: opts.forceFullPrompt,
      });
      if (!prepared.prompt) {
        res
          .writeHead(400, { "Content-Type": "application/json" })
          .end(
            JSON.stringify({
              error: { message: "No non-empty text message found" },
            })
          );
        return;
      }

      const completionId = `chatcmpl-${crypto.randomUUID().replace(/-/g, "")}`;
      const created = Math.floor(Date.now() / 1000);
      const stream = Boolean(body.stream);
      const abortController = new AbortController();

      res.on("close", () => {
        if (!res.writableEnded) {
          abortController.abort();
        }
      });

      if (stream) {
        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
        });
        res.write(
          formatChatCompletionChunk({
            id: completionId,
            model: modelSpec.id,
            created,
            role: "assistant",
          })
        );

        try {
          const fullReply = await opts.runner.runTurn({
            model: modelSpec,
            prompt: prepared.prompt,
            resetChat: prepared.resetChat,
            signal: abortController.signal,
            onDelta: (delta) => {
              if (!res.writableEnded) {
                res.write(
                  formatChatCompletionChunk({
                    id: completionId,
                    model: modelSpec.id,
                    created,
                    content: delta,
                  })
                );
              }
            },
          });

          tracker.commit(modelSpec.id, prepared.normalized, fullReply);

          if (!res.writableEnded) {
            res.write(
              formatChatCompletionChunk({
                id: completionId,
                model: modelSpec.id,
                created,
                finishReason: "stop",
              })
            );
            res.write(SSE_DONE);
            res.end();
          }
        } catch (err) {
          tracker.reset();
          const message = err instanceof Error ? err.message : String(err);
          if (!res.writableEnded) {
            res.write(
              `data: ${JSON.stringify({ error: { message } })}\n\n`
            );
            res.write(SSE_DONE);
            res.end();
          }
        } finally {
          scheduleIdleShutdown();
        }
        return;
      }

      try {
        const fullReply = await opts.runner.runTurn({
          model: modelSpec,
          prompt: prepared.prompt,
          resetChat: prepared.resetChat,
          signal: abortController.signal,
          onDelta: () => {},
        });

        tracker.commit(modelSpec.id, prepared.normalized, fullReply);
        res
          .writeHead(200, { "Content-Type": "application/json" })
          .end(
            formatChatCompletionResponse({
              id: completionId,
              model: modelSpec.id,
              created,
              content: fullReply,
            })
          );
      } catch (err) {
        tracker.reset();
        const message = err instanceof Error ? err.message : String(err);
        res
          .writeHead(502, { "Content-Type": "application/json" })
          .end(JSON.stringify({ error: { message } }));
      } finally {
        scheduleIdleShutdown();
      }
      return;
    }

    res
      .writeHead(404, { "Content-Type": "application/json" })
      .end(JSON.stringify({ error: { message: "Not Found" } }));
  });

  server.on("close", clearIdleTimer);
  return server;
}
