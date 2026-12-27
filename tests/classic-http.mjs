import { join } from "node:path";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseFragment } from "parse5";
import sharp from "sharp";
import {
  paths,
  checkPage,
  withSections,
  revisedOptions,
  oldArticle,
  share,
  headings,
} from "./classic.mjs";
import { convert } from "../scripts/lib/migration.mjs";
import { load, verifyBody } from "../scripts/lib/load.mjs";

const png = readFileSync("tests/fixtures/probe.png");
const [article, page] = paths;
export async function prepareClassic(db, work, state, seed) {
  await sharp(png).resize(32, 18).png().toFile(join(work, "social.png"));
  const plan = await convert(withSections, {
    ...revisedOptions,
    external: work,
    images: { [share]: "social.png" },
  });
  assert.ok(plan.warnings.some((w) => w.reason === "unsafe-link"));
  assert.ok(
    plan.warnings.some(
      (w) => w.id === "48" && w.reason === "heading-id-not-preserved",
    ),
  );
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
  return plan.entries;
}
export async function verifyClassic(origin, db, entries) {
  const restored = db
    .prepare("SELECT slug,status FROM ec_posts WHERE slug LIKE 'classic%'")
    .all();
  assert.deepEqual(
    restored.map((x) => [x.slug, x.status]),
    [["classic", "published"]],
  );
  const asset = db
    .prepare("SELECT alt,caption,size,storage_key FROM media WHERE width=80")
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
  for (const [from, to] of [
    [article.from, article.to],
    ["/" + oldArticle + "/", article.to],
    ["/a+b/", page.to],
    ["/posts/cafe%CC%81", "/posts/caf%C3%A9"],
  ]) {
    const redirect = await get(from, 301);
    assert.equal(
      new URL(redirect.headers.get("location"), origin).href,
      origin + to,
    );
  }
  for (const { to } of paths)
    assert.ok(
      (await text(to)).includes('rel="canonical" href="' + origin + to + '"'),
      to,
    );
  const steps = await text("/posts/caf%C3%A9");
  verifyBody(entries.find((e) => e.sourceId === "48").data.content, steps);
  const sitemap = await text("/sitemap-posts.xml");
  for (const [alias, canonical] of [
    ["/posts/%63lassic", article.to],
    ["/posts/caf%c3%a9", "/posts/caf%C3%A9"],
  ]) {
    assert.ok(
      (await text(alias)).includes(
        'rel="canonical" href="' + origin + canonical + '"',
      ),
    );
    assert.ok(sitemap.includes("<loc>" + origin + canonical + "</loc>"));
  }
  assert.match(steps, /href="\/category\/qa\/">Q&amp;A<\/a>/);
  assert.match(await text("/category/qa/"), /<h1[^>]*>Q&amp;A<\/h1>/);
  assert.ok(
    steps.includes('rel="canonical" href="' + origin + '/posts/caf%C3%A9"'),
  );
  assert.ok(steps.includes('href="/posts/caf%C3%A9#%E7%AF%80"'));
  assert.match(steps, /<h2\b[^>]*>実行方法<\/h2>/);
  assert.ok(steps.includes('href="/pages/wxr-guide"'));
  assert.equal(
    steps.match(/<ol\b[\s\S]*?<\/ol>/)?.[0].replace(/<([^ >]+)[^>]*>/g, "<$1>"),
    "<ol><li>開始<div><pre><code>  a &lt; b\n    参照</code></pre></div><a>参照</a>終了</li><li>次</li></ol>",
  );
  assert.equal(
    steps.match(/<ul\b[\s\S]*?<\/ul>/)?.[0].replace(/<([^ >]+)[^>]*>/g, "<$1>"),
    "<ul><li>冒頭<br><a>資料</a><br>説明<br>続き</li><li>前<h3>小見出し</h3>中<br>後</li></ul>",
  );
  const illustrated = steps.match(/<ol\b[\s\S]*?<\/ol>/g)[1];
  assert.equal(
    illustrated.replace(/<([^ >]+)[^>]*>/g, "<$1>"),
    "<ol><li>前<div><pre><code>x</code></pre></div><h3>図<figure><img><figcaption>図の説明</figcaption></figure>解説</h3>後</li><li>次</li></ol>",
  );
  assert.ok(illustrated.includes('src="' + media + '"'));
  assert.match(
    steps,
    /<blockquote\b[^>]*>[\s\S]*?引用甲[\s\S]*?引用乙[\s\S]*?<\/blockquote>\s*<p\b[^>]*>引用外<\/p>/,
  );
  const guide = await text(page.to);
  checkPage(guide);
  const expected = entries.find((e) => e.sourceId === page.id).data.content;
  verifyBody(expected, guide);
  const formatted = guide.replace("First</p>", "First</p>\n    ");
  assert.notEqual(formatted, guide);
  verifyBody(expected, formatted);
  const linkedFigures = guide.match(/<figure\b[^>]*><a\b.*?<\/figure>/gs);
  assert.equal(linkedFigures.length, 2);
  for (const damaged of [
    guide.replace("First", ""),
    guide.replace(/First<\/p><p\b[^>]*>Second/, "FirstSecond"),
    guide.replace("See <a", "See<a"),
    guide.replace("here</a> now", "here</a>now"),
    guide.replace('alt="単独"', 'alt="別の図"'),
    guide.replace(linkedFigures.join(""), linkedFigures.toReversed().join("")),
    guide.replace("https://example.invalid/note", "/wrong"),
    guide.replaceAll('src="' + media + '"', 'src="/wrong.png"'),
    guide.replace(/First|Second/g, (word) =>
      word === "First" ? "Second" : "First",
    ),
  ]) {
    assert.notEqual(damaged, guide);
    assert.throws(() => verifyBody(expected, damaged), /article body/);
  }
  const content = guide.match(/<article\b[\s\S]*?<\/article>/)[0];
  const markup = content.replace(/<([^ >]+)[^>]*>/g, "<$1>");
  assert.ok(markup.includes("<code>  first</code>"));
  assert.ok(markup.includes("<code>\n second</code>"));
  assert.ok(markup.includes("<code>   </code>"));
  assert.ok(markup.includes("<code>\n</code>"));
  assert.ok(!markup.includes("<code></code>"));
  assert.ok(
    markup.includes("<figcaption>個別</figcaption></figure><p>全体</p>"),
  );
  assert.ok(markup.includes("<figure><img></figure><p>代替</p><p>集合</p>"));
  assert.equal(
    markup.match(/<ul>.*?<\/ul>/s)?.[0],
    "<ul><li>前<br>代替<figure><img></figure>集合<br>後</li>" +
      "<li>前<br>集合<figure><img></figure>代替<br>後</li>" +
      "<li>前<br>代替<br>個別説明<br>後</li>" +
      "<li>前<br>集合<figure><img></figure>後</li></ul>",
  );
  assert.ok(markup.includes("<em>説明</em><br>後文</li>"));
  assert.ok(markup.includes("<li>丙<br><em>丁</em></li>"));
  assert.match(markup, /<li>戊<em><br>己<\/em><\/li>/);
  assert.match(markup, /<li>庚<br>\s*辛<\/li>/);
  assert.match(
    markup,
    /<h2>前<figure><img>.*?<\/figure>後<\/h2><h3><figure><img>.*?<\/figure><\/h3>/,
  );
  assert.ok(content.includes('href="/pages/wxr-guide"'));
  assert.ok(content.includes('href="https://example.invalid/view"'));
  assert.ok(content.includes('href="https://example.invalid/note"'));
  assert.equal(markup.split("挿絵").length, 2);
  assert.equal(markup.split("図の説明").length, 3);
  assert.equal(markup.split("<strong>今の</strong><a>解説</a>").length, 2);
  assert.ok(
    markup.includes("<li>Alpha<br>Beta</li><li>甲<br><em>乙</em></li>"),
  );
  assert.ok(markup.includes("<p>First</p><p>Second</p>"));
  assert.ok(markup.includes("<li>Left</li><li>Right</li>"));
  assert.match(
    content,
    /<ol\b[^>]*start="5"[^>]*><li>五<\/li><li>六<ol\b[^>]*start="3"[^>]*><li>三<\/li><\/ol>補足<\/li><\/ol><ol><li>一<\/li><\/ol>/,
  );
  assert.match(
    markup,
    /<blockquote>[^]*?本文[^]*?出典[^]*?追記[^]*?<\/blockquote><p>引用外<\/p>/,
  );
  assert.ok(content.includes('href="mailto:author@example.invalid"'));
  assert.ok(content.includes('href="tel:+81300000000"'));
  assert.match(
    markup,
    /<blockquote><a>出典<\/a><\/blockquote>\s*<p><a>関連<\/a><\/p>/,
  );
  const social =
    "/_emdash/api/media/file/" +
    db.prepare("SELECT storage_key FROM media WHERE width=32").get()
      .storage_key;
  assert.notEqual(social, media);
  assert.ok(
    guide.includes('property="og:image" content="' + origin + social + '"'),
  );
  assert.equal(
    guide.match(/<article[^>]*>[\s\S]*?<img\b[^>]*src="([^"]+)"/)?.[1],
    media,
  );
  assert.ok(
    guide.indexOf('src="' + media + '"') < guide.indexOf("青い図形は横幅"),
  );
  assert.deepEqual(
    Buffer.from(await (await get(social)).arrayBuffer()),
    await sharp(png).resize(32, 18).png().toBuffer(),
  );
  const html = await text(article.to);
  for (const part of [
    "章",
    "測定結果",
    'href="https://example.invalid/cell"',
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
  const images = [...html.matchAll(/<img\b[^>]*>/g)].map(([tag]) =>
    Object.fromEntries(
      parseFragment(tag).childNodes[0].attrs.map((a) => [a.name, a.value]),
    ),
  );
  assert.equal(images.length, 4);
  assert.equal(images[1].alt, "挿絵");
  assert.equal(images[2].alt, "");
  assert.equal(images[3].alt, "青い長方形");
  for (const caption of ["除外した図の説明", "未対応の図の説明"])
    assert.equal(html.split(caption).length, 2);
  assert.doesNotMatch(html, /<(?:ol|li)\b[^>]*\s(?:start|value|reversed)\b/i);
  const lists = html
    .slice(html.indexOf("<ol"), html.lastIndexOf("</ol>") + 5)
    .replace(/<([^ >]+)[^>]*>/g, "<$1>")
    .replace(/\s/g, "");
  assert.equal(
    lists,
    "<ol><li>手順甲<ul><li>補足甲</li><li>補足乙</li></ul></li><li>手順乙</li></ol><ul><li>親<ol><li>子</li></ol>続き</li><li>兄弟</li><li>項目甲</li><li>項目乙</li></ul><ol><li>A</li><li></li><li>B</li></ol><ul><li>先頭</li><li><ol><li><ul><li>孫</li></ul></li><li>次の子</li></ol></li><li>末尾</li></ul><ol><li>前置き<br>手順丙</li><li>引用前<br>発言<br>出典<br>引用後</li><li>表前<br>見本<br><a>資料</a>図版補足<br>表後</li><li>除外前代替除外後</li><li>画像前<figure><img><figcaption>図の説明</figcaption></figure>画像後</li><li>前<br><ul><li>子</li></ul>後</li><li>次</li><li>表頭<br><ul><li>内側</li></ul>表末</li><li>始補足文終</li><li>最終手順</li></ol>",
  );
  for (const { src } of images) {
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
