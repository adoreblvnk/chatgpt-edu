import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface ModelSpec {
  id: string;
  name: string;
  pickerPatterns: string[];
  contextWindow: number;
  maxTokens: number;
}

export interface BridgeConfig {
  host: string;
  port: number;
  profileDir: string;
  headless: boolean;
  tempChat: boolean;
  strictModel: boolean;
  responseTimeoutMs: number;
  idleMinutes: number;
}

export const CHATGPT_URL = "https://chatgpt.com/";

export const DEFAULT_MODELS: ModelSpec[] = [
  {
    id: "gpt-6",
    name: "GPT-6 (Web)",
    pickerPatterns: ["gpt-6", "6 instant", "gpt 6"],
    contextWindow: 128000,
    maxTokens: 16384,
  },
  {
    id: "gpt-5.6-sol",
    name: "GPT-5.6 Sol (Web)",
    pickerPatterns: ["5.6 sol", "gpt-5.6", "5.6"],
    contextWindow: 128000,
    maxTokens: 16384,
  },
];

export function defaultConfig(): BridgeConfig {
  return {
    host: process.env.CHATGPT_EDU_HOST || "127.0.0.1",
    port: Number(process.env.CHATGPT_EDU_PORT || "4141"),
    profileDir:
      process.env.CHATGPT_EDU_PROFILE ||
      path.join(os.homedir(), ".chatgpt-edu", "profile"),
    headless: process.env.CHATGPT_EDU_HEADLESS !== "0",
    tempChat: process.env.CHATGPT_EDU_TEMP_CHAT !== "0",
    strictModel: process.env.CHATGPT_EDU_STRICT_MODEL === "1",
    responseTimeoutMs: Number(
      process.env.CHATGPT_EDU_TIMEOUT_MS || String(5 * 60 * 1000)
    ),
    idleMinutes: Number(process.env.CHATGPT_EDU_IDLE_MINUTES || "0"),
  };
}

export function resolveModelSpec(modelId: string | undefined): ModelSpec {
  if (!modelId) return DEFAULT_MODELS[0];
  const normalized = modelId.trim().toLowerCase();
  const exact = DEFAULT_MODELS.find((m) => m.id.toLowerCase() === normalized);
  if (exact) return exact;

  if (normalized.includes("5.6") || normalized.includes("sol")) {
    return DEFAULT_MODELS[1];
  }
  if (normalized.includes("6")) {
    return DEFAULT_MODELS[0];
  }

  return {
    id: modelId,
    name: modelId,
    pickerPatterns: [normalized],
    contextWindow: 128000,
    maxTokens: 16384,
  };
}

export function resolveNodeBinary(): string {
  const fromEnv = process.env.CHATGPT_EDU_NODE;
  if (fromEnv && fs.existsSync(fromEnv)) return fromEnv;

  const execName = path.basename(process.execPath);
  if (execName === "node" || execName.startsWith("node")) {
    return process.execPath;
  }

  const pathDirs = (process.env.PATH || "").split(path.delimiter).filter(Boolean);
  for (const dir of pathDirs) {
    const candidate = path.join(dir, "node");
    if (fs.existsSync(candidate)) return candidate;
  }

  for (const fixed of [
    "/opt/homebrew/bin/node",
    "/usr/local/bin/node",
    "/usr/bin/node",
  ]) {
    if (fs.existsSync(fixed)) return fixed;
  }

  const fnmRoot = path.join(
    os.homedir(),
    ".local",
    "share",
    "fnm",
    "node-versions"
  );
  try {
    const versions = fs.readdirSync(fnmRoot).sort().reverse();
    for (const ver of versions) {
      const candidate = path.join(fnmRoot, ver, "installation", "bin", "node");
      if (fs.existsSync(candidate)) return candidate;
    }
  } catch {
    // fnm not installed
  }

  const nvmRoot = path.join(os.homedir(), ".nvm", "versions", "node");
  try {
    const versions = fs.readdirSync(nvmRoot).sort().reverse();
    for (const ver of versions) {
      const candidate = path.join(nvmRoot, ver, "bin", "node");
      if (fs.existsSync(candidate)) return candidate;
    }
  } catch {
    // nvm not installed
  }

  const voltaNode = path.join(os.homedir(), ".volta", "bin", "node");
  if (fs.existsSync(voltaNode)) return voltaNode;

  return "node";
}
