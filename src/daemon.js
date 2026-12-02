import http from "node:http";
import { ChatGPTWebDriver, runInteractiveLogin } from "./browser.js";
import { defaultConfig } from "./config.js";
import { createBridgeServer } from "./server.js";
async function stopRunningServer(host, port) {
    await new Promise((resolve) => {
        const req = http.request(`http://${host}:${port}/shutdown`, { method: "POST", timeout: 1000 }, (res) => {
            res.resume();
            res.on("end", resolve);
        });
        req.on("timeout", () => {
            req.destroy();
            resolve();
        });
        req.on("error", () => resolve());
        req.end();
    });
    await new Promise((r) => setTimeout(r, 350));
}
async function main() {
    const cfg = defaultConfig();
    if (process.argv[2] === "login") {
        await stopRunningServer(cfg.host, cfg.port);
        await runInteractiveLogin(cfg.profileDir, {
            onProgress: (msg) => console.log(msg),
        });
        return;
    }
    const driver = new ChatGPTWebDriver(cfg);
    await driver.init();
    let server;
    const shutdown = async () => {
        server.close();
        await driver.close();
        process.exit(0);
    };
    server = createBridgeServer({
        runner: driver,
        idleTimeoutMs: cfg.idleMinutes > 0 ? cfg.idleMinutes * 60 * 1000 : undefined,
        onShutdown: () => void shutdown(),
    });
    process.on("SIGINT", () => void shutdown());
    process.on("SIGTERM", () => void shutdown());
    server.listen(cfg.port, cfg.host, () => {
        console.log(`chatgpt-edu listening on http://${cfg.host}:${cfg.port}/v1`);
        console.log(`Profile: ${cfg.profileDir}`);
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
