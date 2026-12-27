import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hash } from "node:crypto";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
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
