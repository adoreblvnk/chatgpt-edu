import http from "node:http";
import { ChatGPTWebDriver, runInteractiveLogin } from "./browser.ts";
import { defaultConfig, type BridgeConfig } from "./config.ts";
import { createBridgeServer } from "./server.ts";

function parseArgs(argv: string[]): {
  command: string;
  flags: Record<string, string | boolean>;
} {
  const [command = "serve", ...rest] = argv;
  const flags: Record<string, string | boolean> = {};

  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (!arg.startsWith("--")) continue;
    const key = arg.slice(2);
    const next = rest[i + 1];
    if (next !== undefined && !next.startsWith("--")) {
      flags[key] = next;
      i++;
    } else {
      flags[key] = true;
    }
  }

  return { command, flags };
}

function applyFlags(
  base: BridgeConfig,
  flags: Record<string, string | boolean>
): BridgeConfig {
  return {
    ...base,
    host: typeof flags.host === "string" ? flags.host : base.host,
    port: typeof flags.port === "string" ? Number(flags.port) : base.port,
    profileDir:
      typeof flags.profile === "string" ? flags.profile : base.profileDir,
    headless:
      flags.headed === true
        ? false
        : flags.headless === true
          ? true
          : base.headless,
    tempChat:
      flags["temp-chat"] === true
        ? true
        : flags["no-temp-chat"] === true
          ? false
          : base.tempChat,
    strictModel: flags["strict-model"] === true ? true : base.strictModel,
    idleMinutes:
      typeof flags["idle-minutes"] === "string"
        ? Number(flags["idle-minutes"])
        : base.idleMinutes,
  };
}

async function stopRunningServer(host: string, port: number): Promise<void> {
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
  await new Promise((r) => setTimeout(r, 350));
}

async function main(): Promise<void> {
  const { command, flags } = parseArgs(process.argv.slice(2));
  const cfg = applyFlags(defaultConfig(), flags);

  if (command === "login") {
    await stopRunningServer(cfg.host, cfg.port);
    await runInteractiveLogin(cfg.profileDir, {
      onProgress: (msg) => console.log(msg),
    });
    return;
  }

  const driver = new ChatGPTWebDriver(cfg);
  await driver.init();

  let server: http.Server;
  const shutdown = async () => {
    server.close();
    await driver.close();
    process.exit(0);
  };

  server = createBridgeServer({
    runner: driver,
    forceFullPrompt: cfg.tempChat,
    idleTimeoutMs:
      cfg.idleMinutes > 0 ? cfg.idleMinutes * 60 * 1000 : undefined,
    onShutdown: () => void shutdown(),
  });

  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());

  server.listen(cfg.port, cfg.host, () => {
    console.log(
      `chatgpt-edu listening on http://${cfg.host}:${cfg.port}/v1`
    );
    console.log(`Profile: ${cfg.profileDir}`);
    console.log(`Temporary chat: ${cfg.tempChat ? "enabled" : "disabled"}`);
    console.log(`Browser mode: ${cfg.headless ? "headless" : "headed"}`);
    if (cfg.idleMinutes > 0) {
      console.log(`Idle timeout: ${cfg.idleMinutes} min`);
    }
  });
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
