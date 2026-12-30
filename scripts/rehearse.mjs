import assert from "node:assert/strict";
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  renameSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { convert } from "./lib/migration.mjs";
import { isolated } from "./lib/isolated.mjs";
import { load, verify } from "./lib/load.mjs";
import { snapshot, restore } from "./lib/snapshot.mjs";

let stage = "input";
try {
  const [config, name, mode] = process.argv.slice(2);
  assert.ok(process.argv.length === 5 && ["convert", "build"].includes(mode));
  assert.match(name, /^[a-zA-Z0-9_-]+$/);
  const options = JSON.parse(readFileSync(config, "utf8"));
  assert.equal(new URL(options.origin).origin, options.origin);
  mkdirSync(".private", { mode: 0o700, recursive: true });
  assert.ok(lstatSync(".private").isDirectory());
  const output = join(".private", name + ".json");
  stage = "conversion";
  const plan = await convert(readFileSync(options.wxr, "utf8"), options);
  stage = "private output";
  writeFileSync(output, JSON.stringify(plan, null, 2), {
    flag: "wx",
    mode: 0o600,
  });
  if (mode === "build") {
    stage = "initialization";
    const server = await isolated("build");
    const { state, work, origin } = server;
    let db;
    try {
      await server.start();
      await server.stop();
      const { seed, database } = server.initialized();
      db = new DatabaseSync(database);
      stage = "import";
      await load(plan, { db, work, state, seed });
      db.close();
      db = undefined;
      stage = "snapshot";
      const backup = join(work, "backup");
      const saved = await snapshot(state, backup);
      renameSync(state, join(work, "original"));
      assert.deepEqual(await restore(backup, state), saved);
      stage = "restored HTTP";
      db = new DatabaseSync(database, { readOnly: true });
      await server.start();
      await verify(plan, origin, db);
    } finally {
      db?.close();
      await server.cleanup();
    }
  }
  console.log(JSON.stringify(plan.counts));
} catch {
  console.error("Rehearsal failed during " + stage + ".");
  process.exitCode = 1;
}
