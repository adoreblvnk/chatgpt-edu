import crypto from "node:crypto";
import http from "node:http";
import { resolveModelSpec } from "./config.js";
import { formatConversationPrompt, normalizeMessages, } from "./prompt.js";
import { SSE_DONE, formatChatCompletionChunk } from "./sse.js";
export function createBridgeServer(opts) {
    let idleTimer = null;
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
            console.log(`[chatgpt-edu] idle timeout (${Math.round(opts.idleTimeoutMs / 1000)}s) reached; shutting down`);
            opts.onShutdown?.();
        }, opts.idleTimeoutMs);
        idleTimer.unref();
    };
    scheduleIdleShutdown();
    const server = http.createServer(async (req, res) => {
        const url = new URL(req.url || "/", `http://${req.headers.host || "127.0.0.1"}`);
        if (req.method === "GET" && url.pathname === "/health") {
            res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
                ok: true,
                ready: opts.runner.isReady(),
                busy: opts.runner.isBusy(),
            }));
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
        if (req.method === "POST" && url.pathname === "/v1/chat/completions") {
            const chunks = [];
            for await (const chunk of req) {
                chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
            }
            let body;
            try {
                body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
            }
            catch {
                res
                    .writeHead(400, { "Content-Type": "application/json" })
                    .end(JSON.stringify({ error: { message: "Invalid JSON body" } }));
                return;
            }
            if (!Array.isArray(body.messages) || body.messages.length === 0) {
                res
                    .writeHead(400, { "Content-Type": "application/json" })
                    .end(JSON.stringify({
                    error: { message: "messages must be a non-empty array" },
                }));
                return;
            }
            if (body.stream === false) {
                res
                    .writeHead(400, { "Content-Type": "application/json" })
                    .end(JSON.stringify({
                    error: { message: "Only streaming responses are supported" },
                }));
                return;
            }
            const modelSpec = resolveModelSpec(body.model);
            const prompt = formatConversationPrompt(normalizeMessages(body.messages));
            if (!prompt) {
                res
                    .writeHead(400, { "Content-Type": "application/json" })
                    .end(JSON.stringify({
                    error: { message: "No non-empty text message found" },
                }));
                return;
            }
            clearIdleTimer();
            const completionId = `chatcmpl-${crypto.randomUUID().replace(/-/g, "")}`;
            const created = Math.floor(Date.now() / 1000);
            const abortController = new AbortController();
            res.on("close", () => {
                if (!res.writableEnded) {
                    abortController.abort();
                }
            });
            res.writeHead(200, {
                "Content-Type": "text/event-stream; charset=utf-8",
                "Cache-Control": "no-cache, no-transform",
                Connection: "keep-alive",
            });
            res.write(formatChatCompletionChunk({
                id: completionId,
                model: modelSpec.id,
                created,
                role: "assistant",
            }));
            try {
                await opts.runner.runTurn({
                    model: modelSpec,
                    prompt,
                    signal: abortController.signal,
                    onDelta: (delta) => {
                        if (!res.writableEnded) {
                            res.write(formatChatCompletionChunk({
                                id: completionId,
                                model: modelSpec.id,
                                created,
                                content: delta,
                            }));
                        }
                    },
                });
                if (!res.writableEnded) {
                    res.write(formatChatCompletionChunk({
                        id: completionId,
                        model: modelSpec.id,
                        created,
                        finishReason: "stop",
                    }));
                    res.write(SSE_DONE);
                    res.end();
                }
            }
            catch (err) {
                const message = err instanceof Error ? err.message : String(err);
                if (!res.writableEnded) {
                    res.write(`data: ${JSON.stringify({ error: { message } })}\n\n`);
                    res.write(SSE_DONE);
                    res.end();
                }
            }
            finally {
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
