import assert from "node:assert/strict";
if (process.argv[2] === "--changing-content") {
  await import("../tests/pagination-http.mjs");
  process.exit(0);
}
const origin = process.env.POC_URL || "http://127.0.0.1:4321";
assert.ok(
  ["localhost", "127.0.0.1", "[::1]"].includes(new URL(origin).hostname),
  "Local HTTP test only",
);
const cases = [
  ["/", 200, "記事一覧"],
  ["/posts/日本語/", 200, "日本語の本文"],
  ["/pages/about/", 200, "合成データ"],
  ["/category/tech/", 200, "技術"],
  ["/category/cloud/", 200, "子カテゴリーの検証記事"],
  ["/category/missing/", 404, "見つかりません"],
  ["/tag/example/", 200, "検証"],
  ["/?cursor=garbage", 400, "ページ送り"],
  ["/category/tech/?cursor=garbage", 400, "ページ送り"],
  ["/tag/example/?cursor=garbage", 400, "ページ送り"],
  ["/posts/draft-only/", 404, "見つかりません"],
  ["/posts/missing/", 404, "見つかりません"],
  ["/rss.xml", 200, "<rss"],
  ["/robots.txt", 200, "Disallow: /"],
  ["/_emdash/admin/", 302, ""],
  ["/_emdash/admin/setup", 200, "EmDash"],
  ["/_emdash/api/collections", 401, ""],
  ["/sitemap-posts.xml", 200, "<urlset"],
];
const bodies = new Map();
for (const [path, status, text] of cases) {
  const response = await fetch(new URL(path, origin), { redirect: "manual" });
  const body = await response.text();
  assert.equal(response.status, status, path);
  if (path === "/_emdash/admin/")
    assert.equal(
      new URL(response.headers.get("location"), origin).href,
      new URL("/_emdash/admin/setup", origin).href,
    );
  bodies.set(path, body);
  assert.ok(body.includes(text), `${path}: missing expected content`);
  assert.ok(!body.includes("DRAFT_ONLY_SECRET"), `${path}: draft leak`);
  assert.equal(
    response.headers.get("cache-control"),
    "private, no-store",
    path,
  );
  assert.ok(response.headers.get("x-robots-tag")?.includes("noindex"), path);
  console.log(
    `PASS ${path}: ${status}, content, draft boundary, no-store/noindex`,
  );
}
const article = bodies.get("/posts/日本語/");
const expectedCanonical = new URL("/posts/日本語", origin).href;
assert.ok(
  article.includes(`rel="canonical" href="${expectedCanonical}"`),
  "article canonical uses the local origin and no trailing slash",
);
const sitemap = bodies.get("/sitemap-posts.xml");
assert.ok(
  sitemap.includes(`<loc>${expectedCanonical}</loc>`),
  "canonical matches standard sitemap",
);
assert.ok(!sitemap.includes("draft-only"), "sitemap excludes drafts");
const category = bodies.get("/category/tech/");
assert.match(category, /<h1[^>]*>技術<\/h1>/, "taxonomy has a visible heading");
const child = bodies.get("/category/cloud/");
assert.match(
  child,
  /<h1[^>]*>クラウド<\/h1>/,
  "child taxonomy has its own heading",
);
console.log("PASS canonical/sitemap agreement and taxonomy heading");

const paginationSlugs = Array.from(
  { length: 10 },
  (_, i) => `pagination-${String(i + 1).padStart(2, "0")}`,
);
for (const [path, expectedSlugs, pageSizes] of [
  ["/", [...paginationSlugs, "日本語", "child-category"], [10, 2]],
  ["/category/tech/", [...paginationSlugs, "日本語"], [10, 1]],
  ["/tag/example/", [...paginationSlugs, "日本語"], [10, 1]],
  ["/category/cloud/", ["child-category"], [1]],
]) {
  let page = new URL(path, origin);
  const slugs = [];
  const visited = new Set();
  for (const size of pageSizes) {
    assert.ok(page, `${path}: missing next-page link`);
    assert.equal(page.origin, new URL(origin).origin);
    assert.equal(page.pathname, path, `${path}: next page lost its taxonomy`);
    assert.ok(!visited.has(page.href), `${path}: repeated cursor`);
    visited.add(page.href);
    const response = await fetch(page, { redirect: "manual" });
    assert.equal(response.status, 200, page.href);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    assert.ok(response.headers.get("x-robots-tag")?.includes("noindex"));
    const body = await response.text();
    assert.ok(!body.includes("DRAFT_ONLY_SECRET"), `${path}: draft leak`);
    const pageSlugs = [...body.matchAll(/href="\/posts\/([^"/]+)\/"/g)].map(
      ([, slug]) => decodeURIComponent(slug),
    );
    assert.equal(pageSlugs.length, size, `${path}: page size`);
    if (pageSlugs.includes("日本語"))
      assert.ok(
        body.includes("日本語検証記事"),
        `${path}: missing article title`,
      );
    slugs.push(...pageSlugs);
    const next = [
      ...body.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>\s*次の記事\s*<\/a>/g),
    ];
    assert.ok(next.length <= 1, `${path}: multiple next-page links`);
    page = next.length ? new URL(next[0][1], page) : null;
    if (page)
      assert.ok(page.searchParams.get("cursor"), `${path}: missing cursor`);
  }
  assert.equal(page, null, `${path}: unexpected next page after final entry`);
  assert.equal(new Set(slugs).size, slugs.length, `${path}: duplicate entry`);
  assert.deepEqual(
    slugs.sort(),
    expectedSlugs.sort(),
    `${path}: missing or unexpected entry`,
  );
  console.log(
    `PASS pagination ${path}: ${pageSizes.join(" + ")}, exact entries, no drafts, terminal page`,
  );
}
