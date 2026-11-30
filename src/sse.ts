import type { ModelSpec } from "./config.ts";

export interface StreamChunkOptions {
  id: string;
  model: string;
  created: number;
  content?: string;
  role?: "assistant";
  finishReason?: "stop" | "length" | null;
}

export function formatChatCompletionChunk(opts: StreamChunkOptions): string {
  const delta: Record<string, string> = {};
  if (opts.role) delta.role = opts.role;
  if (opts.content !== undefined) delta.content = opts.content;

  const payload = {
    id: opts.id,
    object: "chat.completion.chunk",
    created: opts.created,
    model: opts.model,
    choices: [
      {
        index: 0,
        delta,
        finish_reason: opts.finishReason ?? null,
      },
    ],
  };

  return `data: ${JSON.stringify(payload)}\n\n`;
}

export const SSE_DONE = "data: [DONE]\n\n";

export function formatChatCompletionResponse(opts: {
  id: string;
  model: string;
  created: number;
  content: string;
}): string {
  return JSON.stringify({
    id: opts.id,
    object: "chat.completion",
    created: opts.created,
    model: opts.model,
    choices: [
      {
        index: 0,
        message: {
          role: "assistant",
          content: opts.content,
        },
        finish_reason: "stop",
      },
    ],
    usage: {
      prompt_tokens: 0,
      completion_tokens: 0,
      total_tokens: 0,
    },
  });
}

export function formatModelsResponse(models: ModelSpec[]): string {
  return JSON.stringify({
    object: "list",
    data: models.map((m) => ({
      id: m.id,
      object: "model",
      created: 1735689600,
      owned_by: "chatgpt-edu",
    })),
  });
}
