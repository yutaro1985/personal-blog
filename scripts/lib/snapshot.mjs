import {
  readdir,
  lstat,
  readFile,
  writeFile,
  mkdir,
  copyFile,
} from "node:fs/promises";
import { join, relative, resolve, dirname } from "node:path";
import { createHash } from "node:crypto";

export async function checkOutputPath(path, source) {
  const parent = dirname(path);
  if (parent !== path) await checkOutputPath(parent, source);
  const stat = await lstat(path).catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (!stat) return;
  if (stat.isSymbolicLink()) throw new Error("Output path contains a symlink");
  if (source && stat.dev === source.dev && stat.ino === source.ino)
    throw new Error("Output must be outside source");
}

async function createOutput(source, dest) {
  const out = resolve(dest);
  const root = await lstat(source);
  if (!root.isDirectory()) throw new Error("Expected a source directory");
  await checkOutputPath(out, root);
  await mkdir(out, { mode: 0o700 });
  return out;
}

async function hashes(root) {
  const result = Object.create(null);
  async function visit(path) {
    const stat = await lstat(path);
    if (stat.isSymbolicLink()) throw new Error("Snapshot refuses symlinks");
    if (stat.isDirectory()) {
      for (const name of (await readdir(path)).sort())
        await visit(join(path, name));
    } else if (stat.isFile())
      result[relative(root, path)] = createHash("sha256")
        .update(await readFile(path))
        .digest("hex");
    else throw new Error("Snapshot supports regular files only");
  }
  await visit(root);
  return result;
}
async function copyChecked(source, dest, expected) {
  for (const name of Object.keys(expected)) {
    const target = join(dest, name);
    await mkdir(dirname(target), { recursive: true, mode: 0o700 });
    await copyFile(join(source, name), target);
  }
  if (JSON.stringify(await hashes(dest)) !== JSON.stringify(expected))
    throw new Error("Snapshot integrity mismatch");
}
/** Caller must stop all writers; this copies emulator files, not a live database. */
export async function snapshot(source, dest, metadata = {}) {
  const src = resolve(source);
  const files = await hashes(src);
  if (!Object.keys(files).length)
    throw new Error("Empty state cannot be a backup");
  const out = await createOutput(src, dest);
  await mkdir(join(out, "state"), { mode: 0o700 });
  await copyChecked(src, join(out, "state"), files);
  await writeFile(
    join(out, "manifest.json"),
    JSON.stringify(
      { version: 1, createdAt: new Date().toISOString(), metadata, files },
      null,
      2,
    ) + "\n",
    { flag: "wx", mode: 0o600 },
  );
  return { files: Object.keys(files).length };
}
export async function restore(backup, dest) {
  const manifest = JSON.parse(
    await readFile(join(backup, "manifest.json"), "utf8"),
  );
  const actual = await hashes(join(backup, "state"));
  if (
    manifest.version !== 1 ||
    !Object.keys(actual).length ||
    JSON.stringify(actual) !== JSON.stringify(manifest.files)
  )
    throw new Error("Backup integrity mismatch");
  const out = await createOutput(backup, dest);
  await copyChecked(join(backup, "state"), out, actual);
  return { files: Object.keys(actual).length };
}
