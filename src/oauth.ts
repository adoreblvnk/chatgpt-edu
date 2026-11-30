import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defaultConfig, resolveNodeBinary } from "./config.ts";

export interface OAuthCredentials {
  access: string;
  refresh: string;
  expires: number;
  accountId?: string;
}

export interface OAuthLoginCallbacks {
  onAuth?: (info: { url: string; instructions?: string }) => void;
  onPrompt?: (opts: {
    message: string;
    placeholder?: string;
    allowEmpty?: boolean;
    secret?: boolean;
  }) => Promise<string>;
  onProgress?: (message: string) => void;
  signal?: AbortSignal;
}

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const SESSION_TOKEN_PLACEHOLDER = "chatgpt-edu-session";

export function hasSavedBrowserProfile(profileDir: string): boolean {
  return fs.existsSync(path.join(profileDir, "Default", "Cookies"));
}

async function stopServerIfRunning(host: string, port: number): Promise<void> {
  await new Promise<void>((resolve) => {
    const req = http.request(
      `http://${host}:${port}/shutdown`,
      { method: "POST", timeout: 1000 },
      (res) => {
        res.resume();
        res.on("end", resolve);
      }
    );
    req.on("timeout", () => {
      req.destroy();
      resolve();
    });
    req.on("error", () => resolve());
    req.end();
  });
}

export async function login(
  callbacks: OAuthLoginCallbacks
): Promise<OAuthCredentials> {
  const cfg = defaultConfig();
  callbacks.onProgress?.("Preparing ChatGPT Edu browser login...");
  await stopServerIfRunning(cfg.host, cfg.port);

  const daemonPath = path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    "daemon.ts"
  );
  const nodeBin = resolveNodeBinary();

  callbacks.onProgress?.(
    "Sign in to your ChatGPT account in the Chromium window. It will close automatically once signed in."
  );

  await new Promise<void>((resolve, reject) => {
    const child = spawn(
      nodeBin,
      [daemonPath, "login", "--profile", cfg.profileDir],
      {
        stdio: ["ignore", "pipe", "pipe"],
      }
    );

    let stderr = "";
    child.stdout?.on("data", (chunk) => {
      const line = String(chunk).trim();
      if (line) callbacks.onProgress?.(line);
    });
    child.stderr?.on("data", (chunk) => {
      stderr += String(chunk);
    });

    const onAbort = () => {
      child.kill("SIGTERM");
      reject(new Error("Login cancelled"));
    };
    callbacks.signal?.addEventListener("abort", onAbort, { once: true });

    child.on("error", (err) => {
      callbacks.signal?.removeEventListener("abort", onAbort);
      reject(err);
    });
    child.on("exit", (code) => {
      callbacks.signal?.removeEventListener("abort", onAbort);
      if (code === 0) resolve();
      else {
        reject(
          new Error(
            stderr.trim() || `ChatGPT login exited with status ${code}`
          )
        );
      }
    });
  });

  if (!hasSavedBrowserProfile(cfg.profileDir)) {
    throw new Error(
      "Browser window closed before ChatGPT profile was created. Run /login again."
    );
  }

  return {
    access: SESSION_TOKEN_PLACEHOLDER,
    refresh: SESSION_TOKEN_PLACEHOLDER,
    expires: Date.now() + SESSION_TTL_MS,
    accountId: "chatgpt-edu",
  };
}

export async function refreshToken(
  credentials: OAuthCredentials
): Promise<OAuthCredentials> {
  const cfg = defaultConfig();
  if (!hasSavedBrowserProfile(cfg.profileDir)) {
    throw new Error("ChatGPT Edu browser profile missing. Run /login first.");
  }
  return {
    ...credentials,
    access: SESSION_TOKEN_PLACEHOLDER,
    refresh: SESSION_TOKEN_PLACEHOLDER,
    expires: Date.now() + SESSION_TTL_MS,
    accountId: "chatgpt-edu",
  };
}

export function getApiKey(credentials: OAuthCredentials): string {
  return credentials.access;
}
