import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  lstatSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { resolve, join, relative } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";

export async function isolated(mode) {
  const socket = createServer();
  socket.listen(0, "127.0.0.1");
  await once(socket, "listening");
  const port = socket.address().port;
  await new Promise((done) => socket.close(done));
  mkdirSync(".private", { recursive: true, mode: 0o700 });
  assert.ok(lstatSync(".private").isDirectory());
  const work = mkdtempSync(resolve(".private/rehearsal-"));
  const state = join(work, "state");
  const config = join(work, "astro.config.mjs");
  writeFileSync(
    config,
    `
import config from ${JSON.stringify(pathToFileURL(resolve("astro.config.mjs")).href)};
import cloudflare from "@astrojs/cloudflare";
export default { ...config, adapter: cloudflare({ imageService: "passthrough", persistState: { path: ${JSON.stringify(state)} } }) };
`,
  );
  const origin = `http://127.0.0.1:${port}`;
  const env = {
    ...process.env,
    ASTRO_TELEMETRY_DISABLED: "1",
    WRANGLER_SEND_METRICS: "false",
    WRANGLER_LOG_PATH: join(work, "logs"),
  };
  let child, exited;
  let log = "";

  async function stop() {
    if (!child) return exited;
    const processToStop = child;
    child = undefined;
    if (!processToStop.pid) return exited;
    try {
      process.kill(-processToStop.pid, "SIGTERM");
    } catch (error) {
      if (error.code !== "ESRCH") throw error;
    }
    const timer = setTimeout(() => {
      try {
        process.kill(-processToStop.pid, "SIGKILL");
      } catch (error) {
        if (error.code !== "ESRCH") throw error;
      }
    }, 5000);
    try {
      await exited;
    } finally {
      clearTimeout(timer);
    }
  }

  async function start() {
    const args =
      mode === "dev"
        ? [
            "node_modules/astro/bin/astro.mjs",
            "dev",
            "--ignore-lock",
            "--config",
            relative(process.cwd(), config),
            "--host",
            "127.0.0.1",
            "--port",
            String(port),
          ]
        : [
            "node_modules/wrangler/bin/wrangler.js",
            "dev",
            "--config",
            "dist/server/wrangler.json",
            "--local",
            "--ip",
            "127.0.0.1",
            "--port",
            String(port),
            "--persist-to",
            state,
          ];
    child = spawn(process.execPath, args, {
      env,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let failure;
    exited = new Promise((done) => {
      child.once("exit", (code) => {
        failure = `Server exited: ${code}`;
        done();
      });
      child.once("error", (error) => {
        failure = error.message;
        done();
      });
    });
    for (const stream of [child.stdout, child.stderr])
      stream.on("data", (chunk) => {
        log = (log + chunk).slice(-6000);
      });
    const deadline = Date.now() + 45000;
    while (Date.now() < deadline && !failure) {
      try {
        const response = await fetch(origin, {
          redirect: "manual",
          signal: AbortSignal.timeout(2000),
        });
        if (response.ok && (await response.text()).includes("記事一覧")) return;
      } catch {
        /* Wait for the owned local server to start. */
      }
      await delay(250);
    }
    throw new Error(`${failure ?? "Server startup timed out"}\n${log}`);
  }

  async function cleanup() {
    await stop();
    rmSync(work, { recursive: true, force: true });
  }
  for (const [signal, code] of [
    ["SIGINT", 130],
    ["SIGTERM", 143],
  ])
    process.once(signal, () => {
      void cleanup().finally(() => process.exit(code));
    });

  function initialized() {
    const directory = join(state, "v3/d1/miniflare-D1DatabaseObject");
    const files = readdirSync(directory).filter((name) =>
      /^[0-9a-f]+\.sqlite$/.test(name),
    );
    assert.equal(files.length, 1);
    const database = join(directory, files[0]);
    function seed(file) {
      const result = spawnSync(
        process.execPath,
        [
          "node_modules/emdash/dist/cli/index.mjs",
          "seed",
          file,
          "--database",
          database,
          "--uploads-dir",
          join(work, "uploads"),
        ],
        { env, encoding: "utf8" },
      );
      assert.equal(result.status, 0, result.stderr + result.stdout);
    }
    return { seed, database };
  }
  return { work, state, start, stop, cleanup, initialized, origin };
}
