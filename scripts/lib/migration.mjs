import assert from "node:assert/strict";
import { wxrSource } from "emdash";
import { inventory } from "./inventory.mjs";
import { body, plain } from "./body.mjs";
import { imageIndex, literals, web } from "./media.mjs";

function slug(value) {
  const decoded = decodeURIComponent(value ?? "").normalize("NFC");
  assert.match(decoded, /^[\p{L}\p{M}\p{N}_-]+$/u);
  return decoded;
}
function pathKey(url) {
  return url.pathname
    .replace(/\/$/, "")
    .split("/")
    .map((part) =>
      encodeURIComponent(decodeURIComponent(part).normalize("NFC")),
    )
    .join("/");
}
function routes(records, { origin, slugs = {} }) {
  const sources = new Map(),
    destinations = new Set(),
    redirects = [];
  for (const { item } of records) {
    assert.ok(!/\/(?:\.|%2e){1,2}(?:\/|$)/i.test(item.url), "path traversal");
    const url = web(item.url);
    assert.equal(url?.origin, origin);
    assert.ok(
      !url.search && !url.hash && !/\/\/|%(?:25|2f|5c)/i.test(url.pathname),
    );
    const from = pathKey(url);
    assert.ok(
      from &&
        !/^\/(?:_emdash|category|tag|_astro)(?:\/|$)|^\/(?:robots\.txt|rss\.xml|sitemap[^/]*\.xml)$/i.test(
          from,
        ),
    );
    const name = slug(slugs[item.id] ?? item.slug);
    const to = "/" + item.type + "s/" + encodeURIComponent(name);
    assert.ok(!sources.has(from) && !destinations.has(to), "duplicate route");
    sources.set(from, { name, to });
    destinations.add(to);
    if (
      decodeURIComponent(url.pathname).replace(/\/$/, "") !==
      decodeURIComponent(to)
    ) {
      const source = url.pathname.replace(/%[a-f0-9]{2}/gi, (part) =>
        part.toUpperCase(),
      );
      redirects.push({ id: item.id, source, destination: to });
      if (source !== url.pathname)
        redirects.push({
          id: item.id + "-original",
          source: url.pathname,
          destination: to,
        });
    }
  }
  for (const [from, { to }] of sources)
    assert.ok(from === to || !sources.has(to), "chain or loop");
  return { sources, redirects };
}
function date(value) {
  assert.match(value, /^[1-9]\d{3}-\d\d-\d\d \d\d:\d\d:\d\d$/);
  const iso = value.replace(" ", "T") + ".000Z";
  assert.equal(new Date(iso).toISOString(), iso);
  return iso;
}
function seoText(meta, field, fallback, warn) {
  const values = [
    meta["_aioseo_" + field],
    meta["_aioseop_" + field],
    meta["_yoast_wpseo_" + (field === "title" ? "title" : "metadesc")],
  ]
    .map(plain)
    .filter(Boolean);
  if (new Set(values).size > 1) warn("conflicting-" + field);
  if (
    values[0] &&
    /#(?:post_(?:title|content|excerpt|date)|site_(?:title|description)|separator_sa|current_(?:date|year|month|day)|author_name|category_title)\b|%%[^%]+%%|%[a-zA-Z_][\w-]*%/.test(
      values[0],
    )
  ) {
    warn("template-" + field);
    return fallback;
  }
  return values[0] || fallback;
}

export async function convert(xml, options) {
  const records = new Map(),
    warnings = [],
    excluded = [];
  const report = inventory(xml, (item, raw) => {
    assert.match(item.id, /^[1-9]\d*$/);
    assert.ok(!records.has(item.id), "duplicate id");
    records.set(item.id, { item, ...raw });
  });
  const eligible = [...records.values()].filter(({ item }) => {
    if (item.type === "attachment") return false;
    if (
      ["post", "page"].includes(item.type) &&
      item.status === "publish" &&
      !item.passwordProtected
    )
      return true;
    excluded.push({
      id: item.id,
      reason: item.passwordProtected
        ? "protected"
        : item.status === "publish"
          ? "type"
          : item.status,
    });
    return false;
  });
  assert.ok(eligible.length, "no public entries");
  const { sources, redirects } = routes(eligible, options);
  const pending = new Set(eligible.map((r) => r.item.id));
  let id;
  const warn = (reason, url) =>
    warnings.push({ id, reason, url: url?.split(/[?#]/, 1)[0] });
  const { image, byId, assets } = imageIndex(records.values(), options, warn);
  const entries = [],
    terms = { category: new Map(), tag: new Map() };
  for await (const post of wxrSource.fetchContent(
    { type: "file", file: new File([xml], "input.xml") },
    { postTypes: ["post", "page"], includeDrafts: false },
  )) {
    id = String(post.sourceId);
    const { item, meta, html, excerpt } = records.get(id);
    assert.equal(post.postType, item.type);
    assert.equal(post.status, item.status);
    if (item.passwordProtected) continue;
    if (item.slug) assert.equal(post.slug, item.slug);
    assert.ok(pending.delete(id), "unexpected source");
    const base = new URL(item.url);
    const { name, to } = sources.get(pathKey(base));
    const link = async (raw) => {
      if (!raw?.trim()) return;
      if (/^(mailto|tel):/i.test(raw)) {
        if (
          !/[\\\x00-\x1f\x7f]|%(?:0[\da-f]|1[\da-f]|7f|5c)|^(?:mailto|tel):\//i.test(
            raw,
          ) &&
          URL.canParse(raw)
        ) {
          const contact = new URL(raw);
          if (contact.pathname.trim()) return contact.href;
        }
        warn("unsafe-link");
        return;
      }
      const url = web(raw, base);
      if (!url) {
        warn("unsafe-link");
        return;
      }
      const asset = await image(raw, base, true);
      if (asset !== false) return asset?.url;
      if (url.origin === options.origin) {
        let target;
        try {
          target = sources.get(pathKey(url));
        } catch (error) {
          if (!(error instanceof URIError)) throw error;
          warn("invalid-link-encoding", url.href);
          return url.href;
        }
        if (target) {
          if (url.hash) warn("unverified-fragment");
          return target.to + url.search + url.hash;
        }
        warn("unknown-link", url.href);
      }
      return url.href;
    };
    const content = await body(html ?? "", {
      link,
      image: (raw) => image(raw, base),
      warn,
    });
    const title = plain(item.title) || plain(post.title);
    const summary = plain(excerpt);
    const featured = meta._thumbnail_id
      ? await image(byId.get(meta._thumbnail_id), base)
      : null;
    const settings = meta._aioseop_opengraph_settings;
    const candidates = [
      ...new Set(
        [
          "_aioseop_opengraph_settings_image",
          "aioseop_opengraph_settings_image",
          "aioseop_opengraph_settings_customimg",
          "image",
          "og_image",
          "customimg",
        ]
          .flatMap((k) => literals(settings, k))
          .filter((x) => web(x)),
      ),
    ];
    if (settings && candidates.length !== 1) warn("unsupported-share-image");
    const share =
      candidates.length === 1 ? await image(candidates[0], base) : null;
    const seo = {
      title: seoText(meta, "title", title, warn),
      description: seoText(meta, "description", summary, warn),
      image: share?.url ?? featured?.url,
    };
    const taxonomies = {};
    for (const { taxonomy, slug: value, label: rawLabel } of item.categories) {
      const kind = taxonomy === "post_tag" ? "tag" : taxonomy;
      if (!Object.hasOwn(terms, kind) || item.type !== "post") {
        warn("unsupported-taxonomy");
        continue;
      }
      const term = slug(value);
      const label = plain(rawLabel);
      if (terms[kind].has(term)) assert.equal(terms[kind].get(term), label);
      terms[kind].set(term, label);
      const list = (taxonomies[kind] ??= []);
      if (!list.includes(term)) list.push(term);
    }
    const data = { title, content, featured_image: featured?.url };
    if (item.type === "post") data.excerpt = summary;
    entries.push({
      sourceId: id,
      from: base.pathname,
      collection: item.type + "s",
      to,
      slug: name,
      data,
      taxonomies,
      seo,
      published: date(item.dateGmt),
      modified: date(item.modifiedGmt),
    });
  }
  assert.equal(pending.size, 0, "missing public source");
  const media = [...assets.values()];
  return {
    entries,
    media,
    redirects,
    terms: Object.fromEntries(
      Object.entries(terms).map(([k, v]) => [
        k,
        Array.from(v, ([slug, label]) => ({ slug, label })),
      ]),
    ),
    warnings,
    excluded,
    counts: {
      items: report.total,
      entries: entries.length,
      media: media.length,
      redirects: redirects.length,
      warnings: warnings.length,
      excluded: excluded.length,
    },
  };
}
