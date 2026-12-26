import { join } from "node:path";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { paths, checkPage, sample, headings } from "./classic.mjs";
import { convert } from "../scripts/lib/migration.mjs";
import { load } from "../scripts/lib/load.mjs";

const png = readFileSync("tests/fixtures/probe.png");
const [article, page] = paths;
export async function prepareClassic(db, work, state, seed) {
  const plan = await convert(sample, {
    origin: "https://fixture.invalid",
    uploads: "tests/fixtures",
  });
  assert.ok(plan.warnings.some((w) => w.reason === "unsafe-link"));
  await load(plan, { db, work, state, seed });
  const row = db
    .prepare("SELECT id,content FROM ec_posts WHERE slug='classic'")
    .get();
  const blocks = JSON.parse(row.content);
  const paragraph = blocks.find(
    (b) => b.children?.[0].text === "日本語の記録。",
  );
  paragraph.children[0].text = "再編集済みの記録。";
  db.prepare("UPDATE ec_posts SET content=? WHERE id=?").run(
    JSON.stringify(blocks),
    row.id,
  );
  seed(join(work, "converted.json"));

  assert.equal(
    db.prepare("SELECT id FROM ec_posts WHERE slug='classic'").get().id,
    row.id,
  );
}
export async function verifyClassic(origin, db) {
  const restored = db
    .prepare("SELECT slug,status FROM ec_posts WHERE slug LIKE 'classic%'")
    .all();
  assert.deepEqual(
    restored.map((x) => [x.slug, x.status]),
    [["classic", "published"]],
  );
  const asset = db
    .prepare("SELECT alt,caption,size,storage_key FROM media")
    .get();
  const media = "/_emdash/api/media/file/" + asset.storage_key;
  assert.equal(asset.size, png.length);
  assert.equal(asset.alt, "青い長方形");
  assert.equal(asset.caption, "図の説明");
  async function get(path, status = 200) {
    const url = new URL(path, origin);
    assert.equal(url.origin, origin);
    const r = await fetch(url, {
      redirect: "manual",
      signal: AbortSignal.timeout(10000),
    });
    assert.equal(r.status, status, path);
    assert.equal(r.headers.get("cache-control"), "private, no-store");
    assert.match(r.headers.get("x-robots-tag"), /noindex/);
    return r;
  }
  async function text(path, status) {
    const body = await (await get(path, status)).text();
    assert.doesNotMatch(
      body,
      /DRAFT_ONLY_SECRET|未公開[0-3]|classic-(draft|private|future|pending)/,
    );
    return body;
  }
  const redirect = await get(article.from, 301);
  assert.equal(
    new URL(redirect.headers.get("location"), origin).href,
    origin + article.to,
  );
  for (const { to } of paths)
    assert.ok(
      (await text(to)).includes('rel="canonical" href="' + origin + to + '"'),
      to,
    );
  checkPage(await text(page.to));
  const html = await text(article.to);
  for (const part of [
    "章",
    "測定結果",
    'href="https://example.invalid/source"',
    'href="https://example.invalid/card"',
    'href="https://example.invalid/panel"',
    'href="https://news.invalid/story?a=1&amp;b=2"',
    'href="/pages/wxr-guide#note"',
    "案内文",
    'href="https://shop.invalid/?a=1&amp;b=2"',
    "商品",
    "  a &lt; b\n    ref",
    "ブロック",
    "再編集済みの記録。",
    `href="${page.to}"`,
    "if (a &lt; b) return;",
    "<table",
    "青い図形",
    'alt="青い長方形"',
    "2026-02-01T15:15:00.000Z",
    "図の説明",
    "<title>検証用タイトル",
    'name="description" content="検証用の説明文"',
    'property="og:image" content="' + origin + media + '"',
    'property="og:url" content="' + origin + article.to + '"',
    "/category/tech/",
    "/tag/example/",
  ])
    assert.ok(html.includes(part), part);
  for (const tag of headings)
    assert.match(html, new RegExp("<" + tag + "[^>]*>章"));
  assert.doesNotMatch(
    html,
    /fixture\.invalid|tracking\.invalid|evil\(\)|<iframe|javascript:evil/,
  );
  const images = [...html.matchAll(/<img\b[^>]*\bsrc="([^"]+)"/g)];
  assert.equal(images.length, 2);
  for (const [, src] of images) {
    const r = await get(src);
    assert.equal(r.headers.get("content-type"), "image/png");
    assert.deepEqual(Buffer.from(await r.arrayBuffer()), png);
  }
  for (const status of ["draft", "private", "pending", "future"])
    await text("/posts/classic-" + status, 404);
  for (const status of [null, "draft", "published"]) {
    const visible = status !== "draft";
    if (status) {
      db.prepare("UPDATE ec_posts SET status=? WHERE slug='classic'").run(
        status,
      );
      db.prepare(
        "UPDATE content_taxonomies SET status=? WHERE entry_id=(SELECT translation_group FROM ec_posts WHERE slug='classic')",
      ).run(status);
    }
    for (const path of [
      "/",
      "/category/tech/",
      "/tag/example/",
      "/rss.xml",
      "/sitemap-posts.xml",
    ]) {
      const body = await text(path);
      assert.equal(body.includes(article.to), visible, path);
      if (path !== "/sitemap-posts.xml")
        assert.equal(body.includes("合成の実験記録"), visible, path);
      if (path === "/" || path === "/rss.xml" || !visible)
        assert.equal(body.includes("画像と表の記録"), visible, path);
      if (visible && path === "/sitemap-posts.xml")
        assert.ok(body.includes("<lastmod>2026-02-03T01:00:00.000Z</lastmod>"));
    }
    const detail = await text(article.to, visible ? 200 : 404);
    assert.equal(detail.includes("再編集済み"), visible);
    if (!visible)
      assert.ok(
        !(await text(article.to + "?_preview=invalid", 404)).includes(
          "再編集済み",
        ),
      );
  }
  console.log(
    "PASS classic WXR, seed replay, canonical/301, restored media, SEO, publication and anonymous preview",
  );
}
