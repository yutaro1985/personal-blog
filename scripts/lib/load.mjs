import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hash } from "node:crypto";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { parseFragment } from "parse5";
import schema from "../../seed/seed.json" with { type: "json" };

export async function load(plan, { db, work, state, seed }) {
  assert.equal(db.prepare("SELECT count(*) n FROM users").get().n, 0);
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      script: "",
      modules: true,
      cf: false,
      host: "127.0.0.1",
      r2Buckets: { MEDIA: "personal-blog-local-media" },
      resourcePersistencePath: join(state, "v3"),
    }),
  );
  try {
    const bucket = await mf.getR2Bucket("MEDIA");
    for (const asset of plan.media) {
      const bytes = readFileSync(asset.file);
      assert.equal(hash("sha256", bytes), asset.sha256);
      await bucket.put(asset.filename, bytes, {
        httpMetadata: { contentType: asset.mime },
      });
      const copy = await bucket.get(asset.filename);
      assert.equal(
        hash("sha256", Buffer.from(await copy.arrayBuffer())),
        asset.sha256,
      );
      db.prepare(
        "INSERT INTO media(id,filename,mime_type,size,width,height,alt,caption,storage_key) VALUES (?,?,?,?,?,?,?,?,?)",
      ).run(
        asset.id,
        asset.filename,
        asset.mime,
        asset.size,
        asset.width,
        asset.height,
        asset.alt,
        asset.caption,
        asset.filename,
      );
    }
  } finally {
    await mf.dispose();
  }
  const fixture = structuredClone(schema);
  fixture.content = { posts: [], pages: [] };
  for (const t of fixture.taxonomies) t.terms = plan.terms[t.name];
  for (const { sourceId, collection, slug, data, taxonomies } of plan.entries)
    fixture.content[collection].push({
      id: "wp-" + sourceId,
      slug,
      status: "published",
      data,
      taxonomies,
    });
  const file = join(work, "converted.json");
  writeFileSync(file, JSON.stringify(fixture), { flag: "wx", mode: 0o600 });
  seed(file);
  function rows() {
    return plan.entries.map(({ collection, slug }) => {
      assert.ok(["posts", "pages"].includes(collection));
      const matches = db
        .prepare(
          "SELECT id,status,translation_group FROM ec_" +
            collection +
            " WHERE slug=?",
        )
        .all(slug);
      assert.equal(matches.length, 1);
      assert.equal(matches[0].status, "published");
      return matches[0];
    });
  }
  const first = rows();
  seed(file);
  assert.deepEqual(rows(), first);
  for (const [index, entry] of plan.entries.entries()) {
    const { collection, published, modified, seo, taxonomies } = entry;
    const row = first[index];
    db.prepare(
      "UPDATE ec_" + collection + " SET published_at=?,updated_at=? WHERE id=?",
    ).run(published, modified, row.id);
    const result = db
      .prepare(
        "UPDATE content_taxonomies SET published_at=?,status='published' WHERE entry_id=? AND collection=?",
      )
      .run(published, row.translation_group, collection);
    assert.equal(result.changes, Object.values(taxonomies).flat().length);
    db.prepare(
      "INSERT INTO _emdash_seo(collection,content_id,seo_title,seo_description,seo_image) VALUES (?,?,?,?,?)",
    ).run(collection, row.id, seo.title, seo.description, seo.image ?? null);
  }
  for (const { id, source, destination } of plan.redirects)
    db.prepare(
      "INSERT INTO _emdash_redirects(id,source,destination) VALUES (?,?,?)",
    ).run(id, source, destination);
  assert.equal(db.prepare("SELECT count(*) n FROM users").get().n, 0);
}

const boundary = Symbol("block");

function* plannedParts(nodes, defs = []) {
  for (const node of nodes) {
    if (node._type !== "span") yield boundary;
    const href =
      node.link ?? defs.find((d) => node.marks?.includes(d._key))?.href;
    if (href) yield ["link", href];
    if (node._type === "span") yield node.text;
    else if (node._type === "image") {
      yield ["image", node.asset.url, node.alt];
    } else if (node._type === "code") yield ["code", node.code];
    else if (node._type === "table") {
      for (const row of node.rows)
        for (const cell of row.cells) {
          yield* plannedParts(cell.content);
          yield boundary;
        }
    } else yield* plannedParts(node.children, node.markDefs);
    if (href) yield ["end-link"];
    if (node.caption) yield node.caption;
    if (node._type !== "span") yield boundary;
  }
}

function* renderedParts(nodes) {
  for (const node of nodes) {
    const block = /^(p|h[1-6]|li|blockquote|figure|pre|th|td)$/.test(
      node.tagName,
    );
    if (block) yield boundary;
    const attr = (name) => node.attrs?.find((a) => a.name === name)?.value;
    if (node.nodeName === "#text") yield node.value;
    else if (node.tagName === "br") yield "\n";
    else if (node.tagName === "img") yield ["image", attr("src"), attr("alt")];
    else if (node.tagName === "pre")
      yield ["code", [...renderedParts(node.childNodes)].join("")];
    else if (node.childNodes) {
      if (node.tagName === "a") yield ["link", attr("href")];
      yield* renderedParts(node.childNodes);
      if (node.tagName === "a") yield ["end-link"];
    }
    if (block) yield boundary;
  }
}

function sequence(parts) {
  const result = [boundary];
  let text = "";
  for (const part of [...parts, boundary]) {
    if (typeof part === "string") {
      text += part;
      continue;
    }
    text = text.replace(/[ \t\r\n\f]+/g, " ");
    if (result.at(-1) === boundary) text = text.replace(/^ /, "");
    if (part === boundary) text = text.replace(/ $/, "");
    if (text) result.push(text);
    text = "";
    if (part !== boundary || result.at(-1) !== boundary) result.push(part);
  }
  return result;
}

export function verifyBody(content, html) {
  const bodies = [];
  function find(node) {
    if (node.tagName === "article")
      bodies.push(
        ...node.childNodes.filter((c) =>
          c.attrs?.some((a) => a.name === "data-entry-body"),
        ),
      );
    else for (const child of node.childNodes ?? []) find(child);
  }
  find(parseFragment(html));
  assert.equal(bodies.length, 1, "Expected one article body");
  assert.deepEqual(
    sequence(renderedParts(bodies[0].childNodes)),
    sequence(plannedParts(content)),
    "Restored article body differs from the migration plan",
  );
}

export async function verify(plan, origin, db) {
  async function get(path, status = 200) {
    const url = new URL(path, origin);
    assert.equal(url.origin, origin);
    const response = await fetch(url, {
      redirect: "manual",
      signal: AbortSignal.timeout(15000),
    });
    assert.equal(response.status, status, path);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    assert.match(response.headers.get("x-robots-tag"), /noindex/);
    return response;
  }
  const redirected = new Set(plan.redirects.map((r) => r.source));
  for (const collection of ["posts", "pages"]) {
    const entries = plan.entries.filter((e) => e.collection === collection);
    assert.equal(
      db.prepare("SELECT count(*) n FROM ec_" + collection).get().n,
      entries.length,
    );
    for (const entry of entries) {
      const row = db
        .prepare(
          "SELECT status,published_at,updated_at FROM ec_" +
            collection +
            " WHERE slug=?",
        )
        .get(entry.slug);
      assert.equal(row.status, "published");
      assert.equal(row.published_at, entry.published);
      assert.equal(row.updated_at, entry.modified);
      const html = await (await get(entry.to)).text();
      if (entry.from !== entry.to && !redirected.has(entry.from))
        await get(entry.from);
      assert.ok(
        html.includes('rel="canonical" href="' + origin + entry.to + '"'),
      );
      assert.ok(html.includes(entry.published));
      verifyBody(entry.data.content, html);
      assert.doesNotMatch(html, /<img\b[^>]*\bsrc="(?:https?:)?\/\//i);
    }
  }
  for (const { source, destination } of plan.redirects) {
    const response = await get(source, 301);
    assert.equal(
      new URL(response.headers.get("location"), origin).href,
      origin + destination,
    );
  }
  for (const asset of plan.media) {
    const response = await get(asset.url);
    assert.equal(
      hash("sha256", Buffer.from(await response.arrayBuffer())),
      asset.sha256,
    );
  }
  for (const [kind, terms] of Object.entries(plan.terms))
    for (const { slug } of terms)
      await get("/" + kind + "/" + encodeURIComponent(slug) + "/");
  await get("/");
  await get("/rss.xml");
  await get("/_emdash/api/collections", 401);
}
