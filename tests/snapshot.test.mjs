import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  symlink,
  realpath,
  readdir,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { snapshot, restore } from "../scripts/lib/snapshot.mjs";
async function fixture() {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "blog-snapshot-")));
  const source = join(dir, "state");
  await mkdir(join(source, "r2"), { recursive: true });
  await writeFile(join(source, "r2", "image.bin"), "image fixture");
  await writeFile(join(source, "data.sqlite"), "db fixture");
  return { dir, source };
}
test("restores the same DB and media bytes into a new directory", async () => {
  const { dir, source } = await fixture();
  await snapshot(source, join(dir, "backup"));
  await restore(join(dir, "backup"), join(dir, "restored"));
  assert.equal(
    await readFile(join(dir, "restored", "data.sqlite"), "utf8"),
    "db fixture",
  );
  assert.equal(
    await readFile(join(dir, "restored", "r2", "image.bin"), "utf8"),
    "image fixture",
  );
});
test("refuses overwriting a backup or a restore target", async () => {
  const { dir, source } = await fixture();
  const backup = join(dir, "backup");
  await snapshot(source, backup);
  await assert.rejects(snapshot(source, backup));
  await assert.rejects(restore(backup, source));
});
test("rejects tampered content before restoration", async () => {
  const { dir, source } = await fixture();
  const backup = join(dir, "backup");
  await snapshot(source, backup);
  await writeFile(join(backup, "state", "data.sqlite"), "corrupt");
  await assert.rejects(restore(backup, join(dir, "restored")), /integrity/);
});
test("rejects symlinks instead of copying outside the snapshot", async () => {
  const { dir, source } = await fixture();
  await symlink("/etc/hosts", join(source, "outside"));
  await assert.rejects(snapshot(source, join(dir, "backup")), /symlink/);
});
for (const operation of [snapshot, restore]) {
  test(`${operation.name} rejects a linked output ancestor before creating files`, async () => {
    const { dir, source } = await fixture();
    const backup = join(dir, "backup");
    await snapshot(source, backup);
    const input = operation === snapshot ? source : backup;
    const alias = join(dir, "alias");
    await symlink(source, alias);
    const before = await readdir(join(source, "r2"));
    await assert.rejects(operation(input, join(alias, "r2", "out")));
    assert.deepEqual(await readdir(join(source, "r2")), before);
  });
}
test("restore refuses a destination inside the backup", async () => {
  const { dir, source } = await fixture();
  const backup = join(dir, "backup");
  await snapshot(source, backup);
  await assert.rejects(restore(backup, join(backup, "state", "copy")));
  assert.ok(!(await readdir(join(backup, "state"))).includes("copy"));
});
test("restore refuses an empty state even with a matching empty manifest", async () => {
  const { dir } = await fixture();
  const backup = join(dir, "empty");
  await mkdir(join(backup, "state"), { recursive: true });
  await writeFile(join(backup, "manifest.json"), '{"version":1,"files":{}}');
  await assert.rejects(restore(backup, join(dir, "copy")));
  assert.ok(!(await readdir(dir)).includes("copy"));
});
test("preserves filenames that match Object prototype names", async () => {
  const { dir, source } = await fixture();
  await writeFile(join(source, "__proto__"), "media bytes");
  await snapshot(source, join(dir, "backup"));
  await restore(join(dir, "backup"), join(dir, "restored"));
  assert.equal(
    await readFile(join(dir, "restored", "__proto__"), "utf8"),
    "media bytes",
  );
});
