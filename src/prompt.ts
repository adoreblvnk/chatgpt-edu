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
