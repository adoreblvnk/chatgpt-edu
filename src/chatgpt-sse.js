export class ChatGptV1SseParser {
    buffer = "";
    activeAssistantTextMsg = false;
    activePatchPath = "";
    accumulated = "";
    completed = false;
    handlers;
    constructor(handlers) {
        this.handlers = handlers;
    }
    pushChunk(rawChunk) {
        if (this.completed)
            return;
        this.buffer += rawChunk.replace(/\r\n/g, "\n");
        let boundary = this.buffer.indexOf("\n\n");
        while (boundary !== -1) {
            const frame = this.buffer.slice(0, boundary);
            this.buffer = this.buffer.slice(boundary + 2);
            this.processFrame(frame);
            if (this.completed)
                return;
            boundary = this.buffer.indexOf("\n\n");
        }
    }
    finish() {
        if (this.completed)
            return;
        if (this.buffer.trim().length > 0) {
            this.processFrame(this.buffer);
            this.buffer = "";
        }
        if (!this.completed) {
            this.completed = true;
            this.handlers.onComplete(this.accumulated);
        }
    }
    processFrame(frame) {
        const dataLines = [];
        for (const line of frame.split("\n")) {
            if (line.startsWith("data:")) {
                dataLines.push(line.slice(5).trimStart());
            }
        }
        if (dataLines.length === 0)
            return;
        const data = dataLines.join("\n").trim();
        if (!data)
            return;
        if (data === "[DONE]") {
            this.completed = true;
            this.handlers.onComplete(this.accumulated);
            return;
        }
        let parsed;
        try {
            parsed = JSON.parse(data);
        }
        catch {
            return;
        }
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
            return;
        }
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
    applyDeltaEvent(op) {
        const v = "v" in op ? op.v : undefined;
        if (typeof v === "object" &&
            v !== null &&
            !Array.isArray(v) &&
            "message" in v &&
            typeof v.message === "object" &&
            v.message !== null) {
            const msg = v.message;
            const role = "author" in msg &&
                typeof msg.author === "object" &&
                msg.author !== null &&
                "role" in msg.author
                ? msg.author.role
                : undefined;
            const contentObj = "content" in msg &&
                typeof msg.content === "object" &&
                msg.content !== null
                ? msg.content
                : null;
            const contentType = contentObj && "content_type" in contentObj
                ? contentObj.content_type
                : undefined;
            if (role === "assistant" && contentType === "text") {
                this.activeAssistantTextMsg = true;
                this.activePatchPath = "/message/content/parts/0";
                const parts = contentObj && "parts" in contentObj && Array.isArray(contentObj.parts)
                    ? contentObj.parts
                    : [];
                const initialPart = typeof parts[0] === "string" ? parts[0] : "";
                if (initialPart.length > 0) {
                    this.emitText(initialPart, "replace");
                }
            }
            else {
                this.activeAssistantTextMsg = false;
                this.activePatchPath = "";
            }
            return;
        }
        if (!this.activeAssistantTextMsg)
            return;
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
    applyPatchLeaf(op) {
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
    emitText(text, mode) {
        if (mode === "replace") {
            if (text.startsWith(this.accumulated)) {
                const delta = text.slice(this.accumulated.length);
                if (delta.length > 0) {
                    this.accumulated = text;
                    this.handlers.onDelta(delta);
                }
            }
            else {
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
