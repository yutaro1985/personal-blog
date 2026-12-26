import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { hash } from "node:crypto";
import {
  classicPosts,
  checkPaths,
  paths,
  source,
  checkPage,
} from "./classic.mjs";

const png = readFileSync("tests/fixtures/probe.png");
const media = "/_emdash/api/media/file/probe.png";
const [article, page] = paths;

export async function prepareClassic(db, work, state, env, seed) {
  checkPaths(paths);
  const entries = await classicPosts(true);
  const [post, guide] = paths.map(({ id, to }) => {
    const entry = entries.find((x) => String(x.sourceId) === id);
    assert.equal(entry.status, "publish");
    assert.equal(to, `/${entry.postType}s/${entry.slug}`);
    return entry;
  });
  const hidden = entries.filter((x) => x.status !== "publish");
  assert.equal(
    db
      .prepare("SELECT count(*) AS n FROM ec_pages WHERE slug=?")
      .get(guide.slug).n,
    0,
    "existing page slug",
  );
  const link = post.content[1].markDefs[0];
  assert.equal(link.href, source.items.find((x) => x.id === page.id).url);
  link.href = page.to;
  const image = post.content.at(-1);
  assert.equal(image.asset.url, post.featuredImage);
  const attachment = source.items.find((x) => x.id === post.meta._thumbnail_id);
  assert.equal(attachment.attachmentUrl, post.featuredImage);
  assert.equal(attachment.altSha256, hash("sha256", image.alt));
  image.caption = "図の説明";
  assert.equal(attachment.excerptSha256, hash("sha256", image.caption));
  image.asset = { _type: "reference", _ref: "probe", url: media };
  const put = spawnSync(
    process.execPath,
    [
      "node_modules/wrangler/bin/wrangler.js",
      "r2",
      "object",
      "put",
      "personal-blog-local-media/probe.png",
      "--local",
      "--persist-to",
      state,
      "--file",
      "tests/fixtures/probe.png",
      "--content-type",
      "image/png",
    ],
    { env, encoding: "utf8" },
  );
  assert.equal(put.status, 0, put.stderr);
  db.prepare(
    "INSERT INTO media(id,filename,mime_type,size,width,height,alt,caption,storage_key) VALUES ('probe','probe.png','image/png',?,80,45,?,?,'probe.png')",
  ).run(png.length, image.alt, image.caption);
  const fixture = JSON.parse(readFileSync("seed/seed.json", "utf8"));
  fixture.content = {
    pages: [
      {
        id: guide.slug,
        slug: guide.slug,
        status: "published",
        data: { title: guide.title, content: guide.content },
      },
    ],
    posts: [
      {
        id: "classic",
        slug: post.slug,
        status: "published",
        data: {
          title: post.title,
          content: post.content,
          excerpt: post.excerpt,
          featured_image: media,
        },
        taxonomies: { category: post.categories, tag: post.tags },
      },
      ...hidden.map((x) => ({
        id: x.slug,
        slug: x.slug,
        status: "draft",
        data: { title: x.title, content: x.content },
      })),
    ],
  };
  const file = join(work, "classic.json");
  writeFileSync(file, JSON.stringify(fixture), { flag: "wx" });
  seed(file);
  const row = db
    .prepare(
      "SELECT id,translation_group,content FROM ec_posts WHERE slug='classic'",
    )
    .get();
  const blocks = JSON.parse(row.content);
  assert.equal(blocks[1].children[0].text, "日本語の記録。");
  blocks[1].children[0].text = "再編集済みの記録。";
  db.prepare(
    "UPDATE ec_posts SET content=?,published_at=?,updated_at=? WHERE id=?",
  ).run(
    JSON.stringify(blocks),
    post.date.toISOString(),
    post.modified.toISOString(),
    row.id,
  );
  db.prepare(
    "UPDATE content_taxonomies SET published_at=? WHERE entry_id=?",
  ).run(post.date.toISOString(), row.translation_group);
  seed(file);
  assert.deepEqual(
    db
      .prepare("SELECT id FROM ec_posts WHERE slug='classic'")
      .all()
      .map((x) => x.id),
    [row.id],
  );
  db.prepare(
    "INSERT INTO _emdash_seo(collection,content_id,seo_title,seo_description,seo_image) VALUES ('posts',?,?,?,?)",
  ).run(
    row.id,
    post.meta._yoast_wpseo_title,
    post.meta._yoast_wpseo_metadesc,
    media,
  );
  db.prepare(
    "INSERT INTO _emdash_redirects(id,source,destination) VALUES ('classic',?,?)",
  ).run(encodeURI(article.from), article.to);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM users").get().n, 0);
}

export async function verifyClassic(origin, db) {
  const restored = db
    .prepare(
      "SELECT slug,status FROM ec_posts WHERE slug LIKE 'classic%' ORDER BY slug",
    )
    .all();
  assert.deepEqual(
    restored.map((x) => [x.slug, x.status]),
    [
      ["classic", "published"],
      ["classic-draft", "draft"],
      ["classic-future", "draft"],
      ["classic-pending", "draft"],
      ["classic-private", "draft"],
    ],
  );
  const asset = db
    .prepare("SELECT alt,caption,size FROM media WHERE id='probe'")
    .get();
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
    "測定結果",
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
  assert.ok(!html.includes("fixture.invalid"));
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
