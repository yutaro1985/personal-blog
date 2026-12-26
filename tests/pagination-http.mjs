// Mutate only a fresh, synthetic database owned by this test invocation.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { resolve, join, relative } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { snapshot, restore } from "../scripts/lib/snapshot.mjs";
import { prepareClassic, verifyClassic } from "./classic-http.mjs";

const mode = process.argv[3];
assert.ok(["dev", "build"].includes(mode), "Pass --changing-content dev|build");
const socket = createServer();
socket.listen(0, "127.0.0.1");
await once(socket, "listening");
const port = socket.address().port;
await new Promise((done) => socket.close(done));
mkdirSync(".private", { recursive: true });
const work = mkdtempSync(resolve(".private/pagination-"));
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
  WRANGLER_SEND_METRICS: "false",
  WRANGLER_LOG_PATH: join(work, "logs"),
};
let child, exited, db;
let log = "";

async function stop() {
  if (!child) return;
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
  db?.close();
  db = undefined;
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

async function page(url, path) {
  assert.equal(url.origin, origin);
  assert.equal(url.pathname, path, "Pagination must retain the taxonomy");
  const response = await fetch(url, {
    redirect: "manual",
    signal: AbortSignal.timeout(10000),
  });
  assert.equal(response.status, 200, url.href);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.ok(response.headers.get("x-robots-tag")?.includes("noindex"));
  const body = await response.text();
  assert.ok(!body.includes("DRAFT_ONLY_SECRET"), "Draft must not leak");
  const slugs = [...body.matchAll(/href="\/posts\/([^"/]+)\/"/g)].map(
    ([, slug]) => decodeURIComponent(slug),
  );
  assert.ok(slugs.length <= 10);
  const links = [
    ...body.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>\s*次の記事\s*<\/a>/g),
  ];
  assert.ok(links.length <= 1);
  const next = links.length ? new URL(links[0][1], url) : null;
  if (next) assert.ok(next.searchParams.get("cursor"));
  return { slugs, next };
}

try {
  await start(); // Initialize the schema in an empty, private state directory.
  await stop();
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
  seed("seed/seed.json");
  db = new DatabaseSync(database);
  assert.equal(db.prepare("SELECT count(*) AS n FROM users").get().n, 0);
  // Equal timestamps deliberately put the ID tie-breaker across the page boundary.
  const date = "2026-01-10T00:00:00.000Z";
  db.prepare("UPDATE ec_posts SET published_at = ?").run(date);
  db.prepare(
    "UPDATE content_taxonomies SET published_at = ? WHERE collection = 'posts'",
  ).run(date);
  const posts = db.prepare("SELECT * FROM ec_posts ORDER BY id DESC").all();
  const terms = db.prepare("SELECT * FROM content_taxonomies").all();
  const insert = (table, row) => {
    const keys = Object.keys(row);
    db.prepare(
      `INSERT INTO ${table} (${keys.map((key) => `"${key}"`).join(",")}) VALUES (${keys.map(() => "?").join(",")})`,
    ).run(...Object.values(row));
  };
  const reset = () => {
    db.exec("BEGIN; DELETE FROM content_taxonomies; DELETE FROM ec_posts;");
    try {
      for (const row of posts) insert("ec_posts", row);
      for (const row of terms) insert("content_taxonomies", row);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  };
  await start();
  const smoke = spawnSync(process.execPath, ["scripts/smoke.mjs"], {
    env: { ...env, POC_URL: origin },
    encoding: "utf8",
    timeout: 45000,
  });
  assert.equal(smoke.status, 0, smoke.stderr + smoke.stdout);
  process.stdout.write(smoke.stdout);
  for (const [path, taxonomy, slug] of [
    ["/"],
    ["/category/tech/", "category", "tech"],
    ["/tag/example/", "tag", "example"],
  ]) {
    const term = taxonomy
      ? db
          .prepare(
            "SELECT translation_group FROM taxonomies WHERE name = ? AND slug = ?",
          )
          .get(taxonomy, slug)
      : null;
    if (taxonomy) assert.ok(term, "Expected synthetic taxonomy");
    const baseline = posts.filter(
      (post) =>
        post.status === "published" &&
        (!term ||
          terms.some(
            (link) =>
              link.entry_id === post.translation_group &&
              link.taxonomy_id === term.translation_group,
          )),
    );
    const boundary = baseline[9];
    assert.ok(boundary && baseline.length > 10);
    for (const scenario of [
      "newest",
      "older",
      "same-time",
      "delete-seen",
      "delete-cursor",
      "delete-unseen",
      "delete-remainder",
      "trash-cursor",
    ]) {
      reset();
      const first = await page(new URL(path, origin), path);
      assert.deepEqual(
        first.slugs,
        baseline.slice(0, 10).map((post) => post.slug),
      );
      assert.ok(first.next);
      let expected = baseline.slice(10);
      const added = [];
      const removed = [];
      const add = (id, slug, published_at) => {
        assert.ok(!posts.some((post) => post.id === id));
        const post = {
          ...boundary,
          id,
          slug,
          title: slug,
          content: "[]",
          excerpt: "Synthetic pagination mutation",
          published_at,
          // Taxonomy pivots reference the content translation group, not its ID.
          translation_group: id,
          live_revision_id: null,
          draft_revision_id: null,
        };
        insert("ec_posts", post);
        for (const link of terms.filter(
          (link) => link.entry_id === boundary.translation_group,
        ))
          insert("content_taxonomies", { ...link, entry_id: id, published_at });
        added.push(post);
        return post;
      };
      db.exec("BEGIN");
      try {
        if (scenario === "newest")
          add("mutation-newest", "mutation-newest", "2026-01-11T00:00:00.000Z");
        if (scenario === "older")
          expected.push(
            add("mutation-older", "mutation-older", "2026-01-09T00:00:00.000Z"),
          );
        if (scenario === "same-time") {
          add(boundary.id + "~", "mutation-tied-before", date);
          expected.push(
            add(boundary.id.slice(0, -1), "mutation-tied-after", date),
          );
          expected.sort((a, b) => (a.id > b.id ? -1 : 1));
        }
        if (scenario === "delete-seen") removed.push(baseline[0]);
        if (["delete-cursor", "trash-cursor"].includes(scenario))
          removed.push(boundary);
        if (scenario === "delete-unseen") removed.push(expected[0]);
        if (scenario === "delete-remainder") removed.push(...expected);
        for (const post of removed) {
          if (scenario === "trash-cursor") {
            db.prepare("UPDATE ec_posts SET deleted_at = ? WHERE id = ?").run(
              date,
              post.id,
            );
            db.prepare(
              "UPDATE content_taxonomies SET deleted_at = ? WHERE entry_id = ?",
            ).run(date, post.translation_group);
          } else {
            db.prepare("DELETE FROM content_taxonomies WHERE entry_id = ?").run(
              post.translation_group,
            );
            db.prepare("DELETE FROM ec_posts WHERE id = ?").run(post.id);
          }
        }
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
      expected = expected.filter((post) => !removed.includes(post));
      const remaining = [];
      const visited = new Set();
      let next = first.next;
      while (next) {
        assert.ok(
          !visited.has(next.href) && visited.size < 3,
          "Pagination must terminate",
        );
        visited.add(next.href);
        const result = await page(next, path);
        remaining.push(...result.slugs);
        next = result.next;
      }
      assert.deepEqual(
        remaining,
        expected.map((post) => post.slug),
        `${path}: ${scenario}`,
      );
      assert.equal(
        new Set([...first.slugs, ...remaining]).size,
        first.slugs.length + remaining.length,
      );
      const current = [
        ...baseline.filter((post) => !removed.includes(post)),
        ...added,
      ].sort((a, b) =>
        a.published_at === b.published_at
          ? a.id > b.id
            ? -1
            : 1
          : a.published_at > b.published_at
            ? -1
            : 1,
      );
      assert.deepEqual(
        (await page(new URL(path, origin), path)).slugs,
        current.slice(0, 10).map((post) => post.slug),
        "Reload must reflect the mutation",
      );
      console.log(
        `PASS ${mode} ${path} ${scenario}: ${remaining.length} remaining, exact order, no duplicates, terminal page`,
      );
    }
  }
  await stop();
  reset();
  await prepareClassic(db, work, state, env, seed);
  db.close();
  db = undefined;
  const backup = join(work, "backup");
  const saved = await snapshot(state, backup);
  const original = join(work, "original");
  renameSync(state, original);
  assert.deepEqual(await restore(backup, state), saved);
  db = new DatabaseSync(database);
  await start();
  await verifyClassic(origin, db);
} finally {
  await cleanup();
}
