import { spawn } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "patchright";
import { ChatGptV1SseParser } from "./chatgpt-sse.js";
import { CHATGPT_URL, resolveNodeBinary, } from "./config.js";
const COMPOSER_SELECTOR = 'div[role="textbox"][contenteditable="true"]:visible, #prompt-textarea:visible, div[contenteditable="true"][data-testid="prompt-textarea"]:visible, textarea[name="prompt-textarea"]:visible';
const SEND_BTN_SELECTOR = 'button[aria-label="Send"]:visible, button[data-testid="send-button"]:visible, button[aria-label="Send prompt"]:visible';
const STOP_BTN_SELECTOR = 'button[aria-label="Stop"]:visible, button[data-testid="stop-button"]:visible, button[aria-label*="Stop generating"]:visible, button[aria-label*="Stop streaming"]:visible';
const MODEL_PICKER_SELECTOR = 'button[aria-label="Select ChatGPT model"]:visible, button[data-testid="model-switcher-dropdown-button"]:visible, button[aria-label*="Model selector"]:visible';
const TEMP_CHAT_ON_BTN_SELECTOR = 'button[aria-label="Temporary chat"]:visible';
const TEMP_CHAT_ACTIVE_BTN_SELECTOR = 'button[aria-label="Turn off temporary chat"]:visible';
const NEW_CHAT_SELECTOR = 'a[aria-label="New chat"]:visible, button[aria-label="New chat"]:visible';
export async function ensureChromiumInstalled(onProgress) {
    const exePath = chromium.executablePath();
    if (fs.existsSync(exePath)) {
        return;
    }
    onProgress?.("Downloading Chromium browser for first-time login...");
    const require = createRequire(import.meta.url);
    const cliJs = path.join(path.dirname(require.resolve("patchright/package.json")), "cli.js");
    const nodeBin = resolveNodeBinary();
    await new Promise((resolve, reject) => {
        const child = spawn(nodeBin, [cliJs, "install", "chromium"], {
            stdio: ["ignore", "pipe", "pipe"],
        });
        child.on("error", reject);
        child.on("exit", (code) => {
            if (code === 0)
                resolve();
            else
                reject(new Error(`patchright install chromium failed (exit ${code})`));
        });
    });
}
export function isAuthenticatedSessionPayload(payload) {
    if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
        return false;
    }
    if ("accessToken" in payload && typeof payload.accessToken === "string" && payload.accessToken.length > 0) {
        return true;
    }
    if ("user" in payload && typeof payload.user === "object" && payload.user !== null) {
        return true;
    }
    return false;
}
async function isContextAuthenticated(context) {
    for (const page of context.pages()) {
        if (page.isClosed())
            continue;
        const url = page.url();
        if (!url.startsWith("https://chatgpt.com"))
            continue;
        const hasComposer = (await page
            .locator(COMPOSER_SELECTOR)
            .count()
            .catch(() => 0)) > 0;
        if (!hasComposer)
            continue;
        const sessionPayload = await page
            .evaluate(async () => {
            try {
                const res = await fetch("/api/auth/session", { credentials: "include" });
                return res.ok ? await res.json() : null;
            }
            catch {
                return null;
            }
        })
            .catch(() => null);
        if (isAuthenticatedSessionPayload(sessionPayload)) {
            return true;
        }
    }
    return false;
}
export async function runInteractiveLogin(profileDir, opts) {
    await ensureChromiumInstalled(opts?.onProgress);
    fs.mkdirSync(profileDir, { recursive: true });
    const context = await chromium.launchPersistentContext(profileDir, {
        headless: false,
        viewport: { width: 1280, height: 860 },
        args: ["--disable-blink-features=AutomationControlled"],
    });
    const page = context.pages()[0] ?? (await context.newPage());
    await page.goto(CHATGPT_URL, { waitUntil: "domcontentloaded" });
    console.log("Opened Chromium at https://chatgpt.com/");
    console.log("Complete your SSO / ChatGPT login; Chromium will close automatically once signed in.");
    let isClosed = false;
    const closed = Promise.withResolvers();
    context.on("close", () => {
        isClosed = true;
        closed.resolve();
    });
    const onAbort = () => {
        isClosed = true;
        void context.close().catch(() => { });
        closed.reject(new Error("Login cancelled"));
    };
    opts?.signal?.addEventListener("abort", onAbort, { once: true });
    const pollAuth = (async () => {
        // Brief grace wait so an already-logged-out page doesn't race initial redirect.
        await delay(1500);
        while (!isClosed) {
            if (await isContextAuthenticated(context)) {
                console.log("Signed in to ChatGPT Edu; saving session and closing Chromium...");
                await delay(800);
                if (!isClosed) {
                    await context.close().catch(() => { });
                }
                return;
            }
            await delay(1200);
        }
    })();
    try {
        await Promise.race([closed.promise, pollAuth]);
        await closed.promise;
    }
    finally {
        isClosed = true;
        opts?.signal?.removeEventListener("abort", onAbort);
    }
}
export class ChatGPTWebDriver {
    config;
    context = null;
    page = null;
    busy = false;
    hasActiveConversation = false;
    activeStream = null;
    queue = Promise.resolve();
    constructor(config) {
        this.config = config;
    }
    isBusy() {
        return this.busy;
    }
    isReady() {
        return this.page !== null && !this.page.isClosed();
    }
    async init() {
        if (this.context && this.page && !this.page.isClosed()) {
            return;
        }
        fs.mkdirSync(this.config.profileDir, { recursive: true });
        this.context = await chromium.launchPersistentContext(this.config.profileDir, this.config.headless
            ? {
                headless: true,
                channel: "chromium",
                viewport: { width: 1280, height: 860 },
                args: ["--disable-blink-features=AutomationControlled"],
            }
            : {
                headless: false,
                viewport: { width: 1280, height: 860 },
                args: ["--disable-blink-features=AutomationControlled"],
            });
        await this.context.exposeFunction("__chatgptEduSseEvent", (event) => {
            const stream = this.activeStream;
            if (!stream)
                return;
            if (event.kind === "chunk" && typeof event.data === "string") {
                stream.parser.pushChunk(event.data);
            }
            else if (event.kind === "eof") {
                stream.parser.finish();
            }
            else if (event.kind === "http_error") {
                stream.reject(new Error(`ChatGPT backend returned HTTP ${event.status ?? "error"}: ${event.data || ""}`));
            }
        });
        await this.context.addInitScript(() => {
            Object.defineProperty(navigator, "webdriver", { get: () => undefined });
            const origFetch = window.fetch.bind(window);
            const notify = async (payload) => {
                const fn = window.__chatgptEduSseEvent;
                if (typeof fn === "function")
                    await fn(payload);
            };
            window.fetch = async (...args) => {
                const res = await origFetch(...args);
                const rawUrl = typeof args[0] === "string"
                    ? args[0]
                    : args[0] instanceof Request
                        ? args[0].url
                        : "";
                let pathname = "";
                try {
                    pathname = new URL(rawUrl, window.location.origin).pathname;
                }
                catch {
                    pathname = "";
                }
                if (pathname === "/backend-api/f/conversation") {
                    if (!res.ok) {
                        const clone = res.clone();
                        clone
                            .text()
                            .then((text) => notify({
                            kind: "http_error",
                            status: res.status,
                            data: text.slice(0, 300),
                        }))
                            .catch(() => notify({ kind: "http_error", status: res.status }));
                        return res;
                    }
                    if (res.body) {
                        const [pageStream, tapStream] = res.body.tee();
                        const reader = tapStream.getReader();
                        const decoder = new TextDecoder();
                        (async () => {
                            try {
                                while (true) {
                                    const { value, done } = await reader.read();
                                    if (done) {
                                        await notify({ kind: "eof" });
                                        break;
                                    }
                                    const chunk = decoder.decode(value, { stream: true });
                                    if (chunk.length > 0) {
                                        await notify({ kind: "chunk", data: chunk });
                                    }
                                }
                            }
                            catch {
                                await notify({ kind: "eof" });
                            }
                        })();
                        return new Response(pageStream, {
                            status: res.status,
                            statusText: res.statusText,
                            headers: res.headers,
                        });
                    }
                }
                return res;
            };
        });
        this.page = this.context.pages()[0] ?? (await this.context.newPage());
        if (this.config.headless) {
            const ua = await this.page.evaluate(() => navigator.userAgent);
            if (ua.includes("HeadlessChrome")) {
                const cdp = await this.context.newCDPSession(this.page);
                await cdp.send("Emulation.setUserAgentOverride", {
                    userAgent: ua.replace(/HeadlessChrome/g, "Chrome"),
                });
            }
        }
        await this.page.goto(CHATGPT_URL, { waitUntil: "domcontentloaded" });
        await this.waitForComposer();
        await this.ensureTempChatState();
        this.hasActiveConversation = false;
    }
    async navigateToNewChat() {
        if (!this.page)
            throw new Error("Browser page is not initialized");
        const newChatBtn = this.page.locator(NEW_CHAT_SELECTOR).first();
        const canClickNewChat = await newChatBtn.isVisible().catch(() => false);
        if (canClickNewChat && this.page.url().startsWith(CHATGPT_URL)) {
            await newChatBtn.click({ timeout: 3000 }).catch(async () => {
                await this.page?.goto(CHATGPT_URL, { waitUntil: "domcontentloaded" });
            });
            await delay(250);
        }
        else {
            await this.page.goto(CHATGPT_URL, { waitUntil: "domcontentloaded" });
        }
        await this.waitForComposer();
        await this.ensureTempChatState();
        this.hasActiveConversation = false;
    }
    async ensureTempChatState() {
        if (!this.page)
            return;
        const active = await this.page
            .locator(TEMP_CHAT_ACTIVE_BTN_SELECTOR)
            .first()
            .isVisible()
            .catch(() => false);
        if (active)
            return;
        const enableBtn = this.page.locator(TEMP_CHAT_ON_BTN_SELECTOR).first();
        if (await enableBtn.isVisible().catch(() => false)) {
            await enableBtn.click();
            await delay(300);
            await this.waitForComposer();
        }
    }
    async waitForComposer() {
        if (!this.page)
            throw new Error("Browser page is not initialized");
        const composer = this.page.locator(COMPOSER_SELECTOR).first();
        try {
            await composer.waitFor({ state: "visible", timeout: 20000 });
            return composer;
        }
        catch {
            const currentUrl = this.page.url();
            const title = await this.page.title().catch(() => "");
            if (title.includes("Just a moment")) {
                throw new Error("Cloudflare challenge blocked headless Chromium. Run `/login` (ChatGPT Edu) or start omp with CHATGPT_EDU_HEADLESS=0.");
            }
            const hasLoginBtn = await this.page
                .locator('button:has-text("Log in"), [data-testid="login-button"]')
                .first()
                .isVisible()
                .catch(() => false);
            if (hasLoginBtn ||
                currentUrl.includes("auth.openai.com") ||
                currentUrl.includes("login")) {
                throw new Error("ChatGPT session is not signed in. Run `/login` and choose ChatGPT Edu.");
            }
            throw new Error(`ChatGPT composer did not become ready at ${currentUrl}. Run \`/login\` or start omp with CHATGPT_EDU_HEADLESS=0.`);
        }
    }
    async selectModel(model) {
        if (!this.page)
            return;
        const picker = this.page.locator(MODEL_PICKER_SELECTOR).first();
        const visible = await picker
            .waitFor({ state: "visible", timeout: 5000 })
            .then(() => true)
            .catch(() => false);
        if (!visible) {
            return;
        }
        const currentLabel = ((await picker.innerText().catch(() => "")) || "")
            .trim()
            .toLowerCase();
        if (model.pickerPatterns.some((p) => currentLabel.includes(p))) {
            return;
        }
        await picker.click();
        await delay(200);
        const menuItems = this.page.locator('[role="menu"] [role="menuitemradio"]:visible, [role="menu"] [role="menuitem"]:visible, [role="listbox"] [role="option"]:visible');
        const count = await menuItems.count();
        for (let i = 0; i < count; i++) {
            const item = menuItems.nth(i);
            const text = ((await item.innerText().catch(() => "")) || "")
                .trim()
                .toLowerCase();
            if (model.pickerPatterns.some((p) => text.includes(p))) {
                await item.click();
                await delay(200);
                return;
            }
        }
        await this.page.keyboard.press("Escape").catch(() => { });
        await delay(100);
    }
    async submitPrompt(composer, prompt) {
        if (!this.page)
            throw new Error("Browser page is not initialized");
        await composer.click();
        await composer.fill(prompt);
        const sendBtn = this.page.locator(SEND_BTN_SELECTOR).first();
        try {
            await sendBtn.click({ timeout: 5000 });
        }
        catch {
            await this.page.keyboard.press("Enter");
        }
    }
    async runTurn(opts) {
        const gate = Promise.withResolvers();
        const previous = this.queue;
        this.queue = previous.then(() => gate.promise);
        await previous;
        this.busy = true;
        try {
            return await this.executeTurn(opts);
        }
        finally {
            this.busy = false;
            gate.resolve();
        }
    }
    async executeTurn(opts) {
        const turnStart = Date.now();
        await this.init();
        if (!this.page)
            throw new Error("Browser page is not initialized");
        if (this.hasActiveConversation) {
            await this.navigateToNewChat();
        }
        const composer = await this.waitForComposer();
        await this.selectModel(opts.model);
        const turnDone = Promise.withResolvers();
        let loggedFirstDelta = false;
        const parser = new ChatGptV1SseParser({
            onDelta: (delta) => {
                if (!loggedFirstDelta) {
                    loggedFirstDelta = true;
                    console.log(`[chatgpt-edu] first_delta in ${Date.now() - turnStart}ms`);
                }
                opts.onDelta(delta);
            },
            onComplete: (fullText) => {
                console.log(`[chatgpt-edu] done in ${Date.now() - turnStart}ms (${fullText.length} chars)`);
                turnDone.resolve(fullText);
            },
            onError: (err) => turnDone.reject(err),
        });
        this.activeStream = {
            parser,
            resolve: turnDone.resolve,
            reject: turnDone.reject,
        };
        const onAbort = () => {
            void this.page
                ?.locator(STOP_BTN_SELECTOR)
                .first()
                .click()
                .catch(() => { });
            console.log(`[chatgpt-edu] aborted after ${Date.now() - turnStart}ms`);
            turnDone.reject(new Error("Request aborted by client"));
        };
        if (opts.signal?.aborted) {
            this.activeStream = null;
            throw new Error("Request aborted by client");
        }
        opts.signal?.addEventListener("abort", onAbort, { once: true });
        const timeoutHandle = setTimeout(() => {
            turnDone.reject(new Error("Timed out waiting for ChatGPT web response"));
        }, this.config.responseTimeoutMs);
        try {
            const submitStart = Date.now();
            await this.submitPrompt(composer, opts.prompt);
            this.hasActiveConversation = true;
            console.log(`[chatgpt-edu] turn model=${opts.model.id} chars=${opts.prompt.length} submitted_in=${Date.now() - submitStart}ms`);
            return await turnDone.promise;
        }
        finally {
            clearTimeout(timeoutHandle);
            opts.signal?.removeEventListener("abort", onAbort);
            this.activeStream = null;
        }
    }
    async close() {
        if (this.context) {
            await this.context.close();
            this.context = null;
            this.page = null;
        }
    }
}
