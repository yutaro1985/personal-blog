import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { wxrSource } from "emdash";
import { inventory } from "../scripts/lib/inventory.mjs";
import seed from "../seed/seed.json" with { type: "json" };

const xml = readFileSync("tests/fixtures/classic.xml", "utf8");
export const source = inventory(xml);
export async function classicPosts(includeDrafts, input = xml) {
  const items = inventory(input).items;
  const converted = await Array.fromAsync(
    wxrSource.fetchContent(
      { type: "file", file: new File([input], "classic.xml") },
      { postTypes: ["post", "page"], includeDrafts },
    ),
  );
  return converted.filter((post) => {
    const matches = items.filter((x) => x.id === String(post.sourceId));
    assert.equal(matches.length, 1);
    const [item] = matches;
    assert.equal(item.slug, post.slug);
    assert.equal(item.type, post.postType);
    assert.equal(item.status, post.status);
    return !item.passwordProtected;
  });
}

export const paths = [
  { id: "41", from: "/旧記録/", to: "/posts/classic" },
  { id: "43", from: "/pages/wxr-guide", to: "/pages/wxr-guide" },
];

const occupied = new Set([
  "/rss.xml",
  "/robots.txt",
  "/sitemap.xml",
  "/sitemap-posts.xml",
  "/sitemap-pages.xml",
  ...Object.entries(seed.content).flatMap(([collection, entries]) =>
    entries.map((x) => `/${collection}/${x.slug}`),
  ),
  ...seed.taxonomies.flatMap((t) => t.terms.map((x) => `/${t.name}/${x.slug}`)),
]);

export function checkPaths(rows, items = source.items) {
  const expected = new Map(
    items
      .filter((x) => x.status === "publish" && !x.passwordProtected)
      .map((x) => {
        const url = new URL(x.url);
        assert.equal(url.href, "https://fixture.invalid" + url.pathname);
        return [x.id, decodeURI(url.pathname)];
      }),
  );
  const destinations = new Set();
  // EmDash also looks up the alternate trailing-slash spelling.
  const key = (path) => path.replace(/\/$/, "");
  const originals = new Set([...expected.values()].map(key));
  assert.equal(originals.size, expected.size);
  for (const { id, from, to } of rows) {
    assert.equal(expected.get(id), from);
    assert.ok(expected.delete(id));
    for (const path of [from, to])
      assert.ok(
        !occupied.has(key(path)) && !path.startsWith("/_emdash/"),
        "occupied route",
      );
    assert.match(to, /^\/[\p{L}\p{N}_-]+(?:\/[\p{L}\p{N}_-]+)*\/?$/u);
    assert.ok(from === to || !originals.has(key(to)), "redirect chain or loop");
    assert.ok(!destinations.has(key(to)), "duplicate canonical");
    destinations.add(key(to));
  }
  assert.equal(expected.size, 0, "unmapped public URL");
}

export function checkPage(html) {
  assert.match(html, /<h1\b[^>]*>移行実験の手引き<\/h1>/);
  assert.match(html, /<p\b[^>]*>青い図形は横幅80ピクセルです。<\/p>/);
}

export const headings = ["h1", "h2", "h3", "h4", "h5", "h6"];
export const sample = xml.replace(
  "<h2>測定結果</h2>",
  `<p><div class="section">${headings.map((tag) => `<${tag}>章<a href="/pages/wxr-guide">次</a></${tag}><p>文`).join("")}</div></p>
<pre><span>  a &lt; b</span>
    <a href="https://example.invalid/source">ref</a></pre>
<iframe title="資料" src="https://example.invalid/card"><a href="https://news.invalid/story?a=1&amp;b=2" onclick="evil()">資料</a></iframe>
<iframe src="https://example.invalid/panel">案内文<a href="/pages/wxr-guide#note">詳細</a><script>evil()</script><img src="https://tracking.invalid/pixel.gif"><a href="javascript:evil()">危険</a></iframe>
<noscript><table><tr><td><a href="https://shop.invalid/?a=1&amp;b=2">商品</a></td></tr></table></noscript>
<script>evil()</script><a onclick="evil()" href="javascript:evil()">危険</a>
<!-- wp:paragraph --><p>ブロック</p><!-- /wp:paragraph --><ul><li>項目</li></ul><h2>測定結果</h2>`,
);
