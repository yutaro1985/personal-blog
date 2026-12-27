import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { join, resolve, posix } from "node:path";
import { hash } from "node:crypto";
import sharp from "sharp";
import { plain } from "./body.mjs";

function checkedPath(path) {
  if (
    typeof path !== "string" ||
    /[\\%:\x00-\x1f]/.test(path) ||
    path.split("/").some((s) => !s || s === "." || s === "..")
  )
    throw new Error("invalid relative path");
  return path;
}
function localFile(root, path) {
  if (!root || lstatSync(root).isSymbolicLink())
    throw new Error("invalid root");
  let file = realpathSync(root);
  for (const part of checkedPath(path).split("/")) {
    file = join(file, part);
    if (lstatSync(file).isSymbolicLink()) throw new Error("symlink");
  }
  if (!lstatSync(file).isFile()) throw new Error("not a file");
  return file;
}

export function web(raw, base) {
  if (!raw || /[\\\x00-\x1f]/.test(raw) || !URL.canParse(raw, base)) return;
  const url = new URL(raw, base);
  if (/^https?:$/.test(url.protocol) && !url.username && !url.password)
    return url;
}

// Read only literal string pairs. Do not interpret serialized objects or references.
export function literals(value, key) {
  return [...(value ?? "").matchAll(/s:\d+:"([^"]+)";s:(\d+):"([^"]*)";/g)]
    .filter((m) => m[1] === key && Buffer.byteLength(m[3]) === Number(m[2]))
    .map((m) => m[3]);
}

export function imageIndex(
  items,
  {
    origin,
    uploads,
    uploadsUrl,
    external,
    images = {},
    exclude = [],
    fixParen = false,
  },
  warn,
) {
  const aliases = new Map(),
    byId = new Map(),
    assets = new Map();
  const key = (url) =>
    url.origin +
    url.pathname.replace(/%[0-9a-f]{2}/gi, (m) => m.toUpperCase()) +
    url.search;
  const prefix = uploadsUrl && web(uploadsUrl);
  if (
    uploadsUrl &&
    (!prefix ||
      prefix.origin !== origin ||
      !prefix.pathname.endsWith("/") ||
      prefix.search ||
      prefix.hash)
  )
    throw new Error("invalid uploads URL");
  function register(url, record) {
    const name = key(url);
    if (aliases.has(name) && aliases.get(name) !== record)
      throw new Error("ambiguous image");
    aliases.set(name, record);
  }
  for (const { item, meta, excerpt } of items) {
    if (
      item.type !== "attachment" ||
      item.passwordProtected ||
      !["inherit", "publish"].includes(item.status)
    )
      continue;
    const attached = web(item.attachmentUrl);
    const path =
      meta._wp_attached_file ||
      (attached?.origin === origin
        ? decodeURIComponent(attached.pathname.split("/uploads/")[1] ?? "")
        : "");
    if (!path) continue;
    checkedPath(path);
    const mapped =
      prefix &&
      new URL(path.split("/").map(encodeURIComponent).join("/"), prefix);
    const url = attached?.origin === origin ? attached : mapped;
    if (!url) continue;
    const record = {
      root: uploads,
      path,
      alt: plain(meta._wp_attachment_image_alt),
      caption: plain(excerpt),
    };
    register(url, record);
    if (mapped) register(mapped, record);
    byId.set(item.id, url.href);
    for (const file of [
      posix.basename(path),
      ...literals(meta._wp_attachment_metadata, "file"),
    ]) {
      if (file === path) continue;
      if (checkedPath(file).includes("/")) throw new Error("invalid thumbnail");
      register(new URL(encodeURIComponent(file), url), record);
      if (mapped) register(new URL(encodeURIComponent(file), mapped), record);
    }
  }
  for (const [raw, path] of Object.entries(images)) {
    const url = web(raw);
    if (!url) throw new Error("invalid image mapping");
    register(url, { root: external, path: checkedPath(path) });
  }
  const omitted = new Set();
  for (const raw of exclude) {
    const url = web(raw);
    if (!url) throw new Error("invalid image exclusion");
    omitted.add(key(url));
  }
  async function image(raw, base, link = false) {
    if (fixParen === true && /^\(https:\/\//.test(raw)) {
      raw = raw.slice(1);
      warn("corrected-parenthesis");
    }
    const url = web(raw, base);
    if (!url) {
      warn("invalid-image");
      return;
    }
    if (omitted.has(key(url))) {
      warn("excluded-image", url.href);
      return;
    }
    const record = aliases.get(key(url));
    if (
      link &&
      !/\.(png|gif|webp|jpe?g|avif|svg)$/i.test(record?.path ?? url.pathname)
    )
      return false;
    if (!record) {
      warn("unmapped-image", url.href);
      return link ? { url: url.href } : undefined;
    }
    const { root, path, alt = "", caption = "" } = record;
    const id = hash("sha256", JSON.stringify([resolve(root), path]));
    if (!assets.has(id)) {
      const file = localFile(root, path);
      const bytes = readFileSync(file);
      const source = sharp(bytes, { failOn: "warning" });
      const info = await source.metadata();
      const { width, height } = info;
      const format =
        info.format === "heif" && info.compression === "av1"
          ? "avif"
          : info.format;
      if (
        !["jpeg", "png", "gif", "webp", "avif"].includes(format) ||
        posix
          .extname(path)
          .toLowerCase()
          .replace(/^\.jpg$/, ".jpeg") !==
          "." + format
      )
        throw new Error("unsupported image");
      if (width <= 1 || height <= 1) {
        warn("pixel");
        return;
      }
      await source.stats();
      const filename = id + posix.extname(path).toLowerCase();
      assets.set(id, {
        id,
        file,
        filename,
        alt,
        caption,
        width,
        height,
        mime: "image/" + format,
        size: bytes.length,
        sha256: hash("sha256", bytes),
        url: "/_emdash/api/media/file/" + filename,
      });
    }
    const asset = assets.get(id);
    asset.alt ||= alt;
    asset.caption ||= caption;
    return { ...asset, alt, caption };
  }
  return { image, byId, assets };
}
