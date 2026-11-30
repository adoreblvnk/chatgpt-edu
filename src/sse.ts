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
