import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  existsSync,
  readdirSync,
  renameSync,
  symlinkSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";

const root = ".wrangler/state/v3/d1/miniflare-D1DatabaseObject";
const file = join(root, "abc123.sqlite");

function fixture(t, account = false) {
  const cwd = mkdtempSync(join(tmpdir(), "blog-seed-cli-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, root), { recursive: true });
  const database = join(cwd, file);
  const db = new DatabaseSync(database);
  try {
    db.exec("CREATE TABLE users (id TEXT)");
    if (account) db.exec("INSERT INTO users VALUES ('synthetic-user')");
  } finally {
    db.close();
  }
  const before = readFileSync(database);
  const cli = join(cwd, "node_modules/emdash/dist/cli");
  mkdirSync(cli, { recursive: true });
  writeFileSync(
    join(cli, "index.mjs"),
    'import { writeFileSync } from "node:fs"; writeFileSync("cli-called", "called");',
  );
  const run = () =>
    spawnSync(
      process.execPath,
      [
        fileURLToPath(new URL("../scripts/seed-local.mjs", import.meta.url)),
        "--server-stopped",
      ],
      { cwd, encoding: "utf8" },
    );
  function refused(reason) {
    const files = readdirSync(cwd, { recursive: true }).sort();
    const result = run();
    assert.equal(result.status, 1);
    assert.match(result.stderr, reason);
    assert.equal(existsSync(join(cwd, "cli-called")), false);
    assert.deepEqual(readFileSync(database), before);
    assert.deepEqual(readdirSync(cwd, { recursive: true }).sort(), files);
  }
  return { cwd, run, refused };
}

test("seed refuses an account-bearing database before invoking the CLI", (t) => {
  fixture(t, true).refused(/Account-bearing database refused/);
});

test("seed accepts an unlinked empty database without an uploads directory", (t) => {
  const { cwd, run } = fixture(t);
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.ok(existsSync(join(cwd, "cli-called")));
});

for (const path of [
  ".wrangler",
  ".wrangler/state",
  root,
  file,
  file + "-wal",
  file + "-shm",
  file + "-journal",
  ".private",
  ".private/seed-uploads",
]) {
  test(`seed refuses a link at ${path} before opening the database or invoking the CLI`, (t) => {
    const { cwd, refused } = fixture(t);
    const link = join(cwd, path);
    const outside = join(cwd, "other");
    if (path.startsWith(".private")) mkdirSync(link, { recursive: true });
    if (path.startsWith(file + "-")) writeFileSync(link, "");
    renameSync(link, outside);
    symlinkSync(outside, link);
    refused(/symlink/);
  });
}
