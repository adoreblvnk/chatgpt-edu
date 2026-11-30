export interface ChatGptSseHandlers {
  onDelta: (delta: string) => void;
  onComplete: (fullText: string) => void;
  onError: (err: Error) => void;
}

export class ChatGptV1SseParser {
  private buffer = "";
  private activeAssistantTextMsg = false;
  private activePatchPath = "";
  private accumulated = "";
  private completed = false;
  private sawEvents = false;
  private readonly handlers: ChatGptSseHandlers;

  constructor(handlers: ChatGptSseHandlers) {
    this.handlers = handlers;
  }

  hasReceivedEvents(): boolean {
    return this.sawEvents;
  }

  getAccumulated(): string {
    return this.accumulated;
  }

  pushChunk(rawChunk: string): void {
    if (this.completed) return;
    this.buffer += rawChunk.replace(/\r\n/g, "\n");

    let boundary = this.buffer.indexOf("\n\n");
    while (boundary !== -1) {
      const frame = this.buffer.slice(0, boundary);
      this.buffer = this.buffer.slice(boundary + 2);
      this.processFrame(frame);
      if (this.completed) return;
      boundary = this.buffer.indexOf("\n\n");
    }
  }

  finish(): void {
    if (this.completed) return;
    if (this.buffer.trim().length > 0) {
      this.processFrame(this.buffer);
      this.buffer = "";
    }
    if (!this.completed) {
      this.completed = true;
      this.handlers.onComplete(this.accumulated);
    }
  }

  private processFrame(frame: string): void {
    const dataLines: string[] = [];
    for (const line of frame.split("\n")) {
      if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
    if (dataLines.length === 0) return;

    const data = dataLines.join("\n").trim();
    if (!data) return;

    if (data === "[DONE]") {
      this.completed = true;
      this.handlers.onComplete(this.accumulated);
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(data);
    } catch {
      return;
    }

    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return;
    }
    this.sawEvents = true;

    if ("error" in parsed && parsed.error) {
      this.completed = true;
      this.handlers.onError(new Error(String(parsed.error)));
      return;
    }

    if ("type" in parsed && typeof parsed.type === "string") {
      if (parsed.type === "message_stream_complete") {
        this.completed = true;
        this.handlers.onComplete(this.accumulated);
      }
      return;
    }

    this.applyDeltaEvent(parsed);
  }

  private applyDeltaEvent(op: object): void {
    const v = "v" in op ? op.v : undefined;
    if (
      typeof v === "object" &&
      v !== null &&
      !Array.isArray(v) &&
      "message" in v &&
      typeof v.message === "object" &&
      v.message !== null
    ) {
      const msg = v.message;
      const role =
        "author" in msg &&
        typeof msg.author === "object" &&
        msg.author !== null &&
        "role" in msg.author
          ? msg.author.role
          : undefined;
      const contentObj =
        "content" in msg &&
        typeof msg.content === "object" &&
        msg.content !== null
          ? msg.content
          : null;
      const contentType =
        contentObj && "content_type" in contentObj
          ? contentObj.content_type
          : undefined;
      if (role === "assistant" && contentType === "text") {
        this.activeAssistantTextMsg = true;
        this.activePatchPath = "/message/content/parts/0";
        const parts =
          contentObj && "parts" in contentObj && Array.isArray(contentObj.parts)
            ? contentObj.parts
            : [];
        const initialPart = typeof parts[0] === "string" ? parts[0] : "";
        if (initialPart.length > 0) {
          this.emitText(initialPart, "replace");
        }
      } else {
        this.activeAssistantTextMsg = false;
        this.activePatchPath = "";
      }
      return;
    }

    if (!this.activeAssistantTextMsg) return;

    if (Array.isArray(v)) {
      for (const nested of v) {
        if (typeof nested === "object" && nested !== null) {
          this.applyPatchLeaf(nested);
        }
      }
      return;
    }

    this.applyPatchLeaf(op);
  }

  private applyPatchLeaf(op: object): void {
    const p = "p" in op && typeof op.p === "string" ? op.p : undefined;
    const path = p ?? this.activePatchPath;
    if (p !== undefined && p.startsWith("/message/content/parts/")) {
      this.activePatchPath = p;
    }

    if (path !== "/message/content/parts/0") {
      return;
    }

    const v = "v" in op ? op.v : undefined;
    const o = "o" in op ? op.o : undefined;
    if (typeof v === "string") {
      this.emitText(v, o === "replace" ? "replace" : "append");
    }
  }

  private emitText(text: string, mode: "append" | "replace"): void {
    if (mode === "replace") {
      if (text.startsWith(this.accumulated)) {
        const delta = text.slice(this.accumulated.length);
        if (delta.length > 0) {
          this.accumulated = text;
          this.handlers.onDelta(delta);
        }
      } else {
        this.accumulated = text;
        this.handlers.onDelta(text);
      }
      return;
    }

    if (text.length > 0) {
      this.accumulated += text;
      this.handlers.onDelta(text);
    }
  }
}
