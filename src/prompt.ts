export interface ContentPart {
  type?: string;
  text?: string;
}

export interface ChatMessage {
  role: string;
  content: string | ContentPart[] | null | undefined;
}

export interface NormalizedMessage {
  role: string;
  text: string;
}

export function extractTextContent(
  content: ChatMessage["content"]
): string {
  if (typeof content === "string") {
    return content;
  }
  if (!Array.isArray(content)) {
    return "";
  }
  return content
    .filter((part) => part && typeof part.text === "string")
    .map((part) => part.text as string)
    .join("\n");
}

export function normalizeMessages(
  messages: ChatMessage[]
): NormalizedMessage[] {
  return messages
    .map((m) => ({
      role: (m.role || "user").toLowerCase(),
      text: extractTextContent(m.content).trim(),
    }))
    .filter((m) => m.text.length > 0);
}

export function formatConversationPrompt(
  messages: NormalizedMessage[]
): string {
  if (messages.length === 0) {
    return "";
  }
  if (messages.length === 1 && messages[0].role === "user") {
    return messages[0].text;
  }

  const systemParts: string[] = [];
  const turnParts: string[] = [];

  for (const msg of messages) {
    if (msg.role === "system" || msg.role === "developer") {
      systemParts.push(msg.text);
    } else if (msg.role === "assistant") {
      turnParts.push(`[Assistant]\n${msg.text}`);
    } else if (msg.role === "tool") {
      turnParts.push(`[Tool Output]\n${msg.text}`);
    } else {
      turnParts.push(`[User]\n${msg.text}`);
    }
  }

  const sections: string[] = [];
  if (systemParts.length > 0) {
    sections.push(`[Instructions]\n${systemParts.join("\n\n")}`);
  }
  if (turnParts.length > 0) {
    sections.push(turnParts.join("\n\n"));
  }

  if (
    messages[messages.length - 1]?.role === "user" &&
    (systemParts.length > 0 || turnParts.length > 1)
  ) {
    sections.push("Respond to the final [User] message above.");
  }

  return sections.join("\n\n");
}

export interface PreparedTurn {
  resetChat: boolean;
  prompt: string;
  normalized: NormalizedMessage[];
}

export class ConversationTracker {
  private activeModel: string | null = null;
  private history: NormalizedMessage[] = [];

  prepare(
    modelId: string,
    messages: ChatMessage[],
    opts?: { forceFullPrompt?: boolean }
  ): PreparedTurn {
    const normalized = normalizeMessages(messages);
    if (normalized.length === 0) {
      return { resetChat: true, prompt: "", normalized };
    }

    const last = normalized[normalized.length - 1];
    const canContinue =
      !opts?.forceFullPrompt &&
      this.activeModel === modelId &&
      this.history.length > 0 &&
      normalized.length === this.history.length + 1 &&
      last.role === "user" &&
      this.history.every(
        (prev, idx) =>
          prev.role === normalized[idx].role &&
          prev.text === normalized[idx].text
      );

    if (canContinue) {
      return {
        resetChat: false,
        prompt: last.text,
        normalized,
      };
    }

    return {
      resetChat: true,
      prompt: formatConversationPrompt(normalized),
      normalized,
    };
  }

  commit(
    modelId: string,
    sentMessages: NormalizedMessage[],
    assistantReply: string
  ): void {
    this.activeModel = modelId;
    this.history = [
      ...sentMessages,
      { role: "assistant", text: assistantReply.trim() },
    ];
  }

  reset(): void {
    this.activeModel = null;
    this.history = [];
  }
}
