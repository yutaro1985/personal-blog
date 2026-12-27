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

export const oldArticle = encodeURIComponent("旧記録").toLowerCase();
export const share = "https://cdn.invalid/social.png";
export const revised = sample
  .replace("旧記録", oldArticle)
  .replace("/pages/wxr-guide</link>", "/a+b/</link>")
  .replaceAll('href="/pages/wxr-guide', 'href="/a+b/')
  .replaceAll(
    'href="https://fixture.invalid/pages/wxr-guide',
    'href="https://fixture.invalid/a+b/',
  )
  .replace(
    "<wp:post_type>page",
    `
<wp:postmeta><wp:meta_key>_thumbnail_id</wp:meta_key><wp:meta_value>42</wp:meta_value></wp:postmeta>
<wp:postmeta><wp:meta_key>_aioseop_opengraph_settings</wp:meta_key><wp:meta_value>s:5:"image";s:${share.length}:"${share}";</wp:meta_value></wp:postmeta>
<wp:post_type>page`,
  )
  .replace(
    "<ul><li>項目</li></ul>",
    `
<ol><li><p>手順甲</p><ul><li><p>補足甲</p></li><li><p>補足乙</p></li></ul></li><li><p>手順乙</p></li></ol>
<ul><li><p>親</p><ol><li>子</li></ol><p>続き</p></li><li>兄弟</li><li><p>項目甲</p></li><li><p>項目乙</p></li></ul>
<ol><li>A</li><li></li><li>B</li></ol>
<ul><li>先頭</li><li><ol><li><ul><li>孫</li></ul></li><li>次の子</li></ol></li><li>末尾</li></ul>
<ol><li>前置き<p>手順丙</p></li>
<li>引用前<img width="1" src="/pixel"><blockquote><p>発言</p><p>出典</p></blockquote>引用後</li>
<li>表前<table><tr><th>見本</th><td><a href="https://example.invalid/cell">資料</a><img src="https://cdn.invalid/no.png" alt="図版">補足</td></tr></table>表後</li>
<li>除外前<img src="https://cdn.invalid/drop%2f.png?sig=hidden" alt="代替">除外後</li><li>画像前<figure><img src="/uploads/probe.png" alt="挿絵"><figcaption>図の説明</figcaption></figure>画像後</li>
<li>前<blockquote><ul><li>子</li></ul></blockquote>後</li><li>次</li>
<li>表頭<table><tr><td><div><ul><li>内側</li></ul></div></td></tr></table>表末</li>
<li>始<img width="1" src="/pixel"><img height="1" alt="" src="/pixel"><img height="1px" alt="補足文" src="/pixel">終</li><li>最終手順</li></ol>
<img src="/uploads/probe.png" alt="">
<figure><img src="https://cdn.invalid/drop%2f.png?sig=hidden#view"><figcaption>除外した図の説明</figcaption></figure>
<figure><img src="https://cdn.invalid/unknown.png?sig=hidden"><figcaption>未対応の図の説明</figcaption></figure>`,
  );
export const withSections = revised
  .replace(
    "青い図形は横幅80ピクセルです。</p>",
    `青い図形は横幅80ピクセルです。</p>
<ul><li>前<figure><img src="https://cdn.invalid/no.png" alt="代替"><img src="/uploads/probe.png"><figcaption>集合</figcaption></figure>後</li>
<li>前<figure><figcaption>集合</figcaption><img src="/uploads/probe.png"><img src="https://cdn.invalid/no.png" alt="代替"></figure>後</li>
<li>前<br><figure><img src="https://cdn.invalid/no.png" alt="代替"><figcaption>個別説明</figcaption></figure><br>後</li>
<li>前<figure><figcaption>集合</figcaption><img src="/uploads/probe.png"><img src="https://cdn.invalid/no.png" alt=""></figure>後</li></ul>
<pre>
  first</pre><pre>

 second</pre><h2>前<img src="/uploads/probe.png">後</h2><h3><img src="/uploads/probe.png" alt="単独"></h3>
<figure><a href="/a+b/"><img src="/uploads/probe.png"></a><figcaption>挿絵</figcaption></figure>
<figure><a href="https://example.invalid/view"><img src="/uploads/probe.png"></a><figcaption><strong>今の</strong><a href="https://example.invalid/note">解説</a></figcaption></figure>
<figure><figure><img src="/uploads/probe.png" alt="内側"><figcaption>個別</figcaption></figure><figcaption>全体</figcaption></figure>
<figure><img src="/uploads/probe.png"><img src="https://cdn.invalid/no.png" alt="代替"><figcaption>集合</figcaption></figure>
<ul><li>文頭<figure><img src="/uploads/probe.png"><figcaption><em>説明</em></figcaption></figure>後文</li><li><p>丙</p>
<em>丁</em></li><li><p>戊</p><em>
己</em></li><li><p>庚</p>
  <p>辛</p></li></ul>
<p>See <a href="https://example.invalid/here">here</a> now</p>
<pre></pre><pre>
</pre><pre>   </pre><pre>

</pre>
<ul><li><p>Alpha</p>Beta</li><li><p>甲</p><em>乙</em></li></ul>
<table><tr><td><p>First</p><p>Second</p></td><td><ul><li>Left</li><li>Right</li></ul></td></tr></table>
<ol start="5"><li>五</li><li>六<ol start="3"><li>三</li></ol>補足</li></ol><ol><li>一</li></ol>
<blockquote><p>本文</p><cite>出典</cite><div>追記</div></blockquote><p>引用外</p>
<a href="mailto:author@example.invalid">メール</a><a href="tel:+81300000000">電話</a><a name="s"></a>
<blockquote><a href="https://example.invalid/ref" title="出典"></a></blockquote>
<p><a href="https://example.invalid/out" title="関連"></a></p>`,
  )
  .replace(
    "</channel>",
    `<item><title>手順書</title><link>https://fixture.invalid/posts/cafe%CC%81</link>
<wp:post_id>48</wp:post_id><wp:post_type>post</wp:post_type><wp:post_name>café</wp:post_name><wp:status>publish</wp:status>
<wp:post_date_gmt>2026-01-01 00:00:00</wp:post_date_gmt><wp:post_modified_gmt>2026-01-02 00:00:00</wp:post_modified_gmt>
<category domain="category" nicename="qa"><![CDATA[Q&amp;A]]></category>
<content:encoded><![CDATA[<a href="#節">手順へ</a><h2 id="節">実行方法</h2>
<ol><li>開始<pre>  a &lt; b
    <a href="/a+b/">参照</a></pre>終了</li><li>次</li></ol>
<ul><li>冒頭<iframe src="https://example.invalid/frame" title="資料">説明</iframe>続き</li>
<li>前<h3>小見出し</h3>中<hr>後</li></ul>
<ol><li>前<pre>x</pre><h3>図<img src="/uploads/probe.png">解説</h3>後</li><li>次</li></ol>
<blockquote><p>引用甲</p><p>引用乙</p></blockquote><p>引用外</p>]]></content:encoded>
</item></channel>`,
  );
export const revisedOptions = {
  origin: "https://fixture.invalid",
  uploads: "tests/fixtures",
  exclude: ["https://cdn.invalid/drop%2F.png?sig=hidden"],
};
