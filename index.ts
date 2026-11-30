import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
import {
  DEFAULT_MODELS,
  defaultConfig,
  resolveNodeBinary,
} from "./src/config.ts";
import {
  getApiKey,
  hasSavedBrowserProfile,
  login,
  refreshToken,
} from "./src/oauth.ts";

const cfg = defaultConfig();
const BASE_URL = `http://${cfg.host}:${cfg.port}`;
const DAEMON_PATH = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "src",
  "daemon.ts"
);
const LOG_PATH = path.join(os.homedir(), ".chatgpt-edu", "serve.log");
const IDLE_MINUTES = cfg.idleMinutes > 0 ? cfg.idleMinutes : 30;

let startingPromise: Promise<void> | null = null;

function requestJson(
  method: "GET" | "POST",
  pathname: string,
  timeoutMs = 1000
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      `${BASE_URL}${pathname}`,
      { method, timeout: timeoutMs },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) =>
          chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c))
        );
        res.on("end", () => {
          resolve({
            status: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      }
    );
    req.on("timeout", () => req.destroy(new Error("Request timeout")));
    req.on("error", reject);
    req.end();
  });
}

async function isServerHealthy(): Promise<boolean> {
  try {
    const res = await requestJson("GET", "/health", 800);
    return res.status === 200;
  } catch {
    return false;
  }
}

function readLogTail(): string {
  try {
    const text = fs.readFileSync(LOG_PATH, "utf8").trim();
    return text.split("\n").slice(-6).join(" | ");
  } catch {
    return "";
  }
}

async function ensureServer(): Promise<void> {
  if (!hasSavedBrowserProfile(cfg.profileDir)) {
    throw new Error(
      "ChatGPT Edu is not signed in. Run /login and select ChatGPT Edu first."
    );
  }
  if (await isServerHealthy()) return;
  if (startingPromise) return startingPromise;

  startingPromise = (async () => {
    fs.mkdirSync(path.dirname(LOG_PATH), { recursive: true });
    const logFd = fs.openSync(LOG_PATH, "a");
    const nodeBin = resolveNodeBinary();

    let exitCode: number | null = null;
    const child = spawn(
      nodeBin,
      [
        DAEMON_PATH,
        "serve",
        "--host",
        cfg.host,
        "--port",
        String(cfg.port),
        "--idle-minutes",
        String(IDLE_MINUTES),
      ],
      {
        detached: true,
        stdio: ["ignore", logFd, logFd],
      }
    );
    child.on("exit", (code) => {
      exitCode = code ?? 1;
    });
    child.unref();
    fs.closeSync(logFd);

    const deadline = Date.now() + 25000;
    while (Date.now() < deadline) {
      if (await isServerHealthy()) return;
      if (exitCode !== null) {
        const tail = readLogTail();
        throw new Error(
          tail ||
            `chatgpt-edu daemon exited with code ${exitCode}. Run /login to sign in.`
        );
      }
      await new Promise((r) => setTimeout(r, 250));
    }

    throw new Error(
      `Timed out waiting for chatgpt-edu daemon on ${BASE_URL}. Check ${LOG_PATH}`
    );
  })().finally(() => {
    startingPromise = null;
  });

  return startingPromise;
}

export default function chatgptEduPlugin(pi: ExtensionAPI) {
  pi.setLabel("ChatGPT Edu");

  pi.registerProvider("chatgpt-edu", {
    baseUrl: `${BASE_URL}/v1`,
    api: "openai-completions",
    oauth: {
      name: "ChatGPT Edu",
      login,
      refreshToken,
      getApiKey,
    },
    models: DEFAULT_MODELS.map((m) => ({
      id: m.id,
      name: m.name,
      reasoning: false,
      input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: m.contextWindow,
      maxTokens: m.maxTokens,
      compat: {
        supportsDeveloperRole: false,
        supportsReasoningEffort: false,
      },
    })),
  });

  pi.on("session_start", async (_event, ctx) => {
    if (
      ctx.model?.provider === "chatgpt-edu" &&
      hasSavedBrowserProfile(cfg.profileDir)
    ) {
      void ensureServer().catch(() => {});
    }
  });

  pi.on("before_provider_request", async (event, ctx) => {
    if (ctx.model?.provider === "chatgpt-edu") {
      await ensureServer();
    }
    return event.payload;
  });

  pi.registerCommand("chatgpt-status", {
    description: "Check the local chatgpt-edu background browser bridge status",
    handler: async (_args, ctx) => {
      try {
        const res = await requestJson("GET", "/health", 800);
        if (res.status === 200) {
          ctx.ui.notify(`chatgpt-edu active on ${BASE_URL}: ${res.body}`, "info");
          return;
        }
      } catch {
        // Not running
      }
      ctx.ui.notify(
        "chatgpt-edu bridge is idle/stopped (starts automatically on prompt).",
        "info"
      );
    },
  });
}
