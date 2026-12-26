import test from "node:test";
import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { readFileSync } from "node:fs";
import { inventory } from "../scripts/lib/inventory.mjs";
import {
  classicPosts,
  checkPaths,
  paths,
  source,
  checkPage,
} from "./classic.mjs";

test("page 43 rejects an occupied slug or another page body", () => {
  const [article, page] = paths;
  const items = source.items.map((x) =>
    x.id === "43" ? { ...x, url: "https://fixture.invalid/pages/about" } : x,
  );
  assert.throws(
    () =>
      checkPaths(
        [article, { ...page, from: "/pages/about", to: "/pages/about" }],
        items,
      ),
    /occupied route/,
  );
  assert.throws(
    () =>
      checkPage(
        "<h1>移行実験の手引き</h1><p>合成データのみを使って検証しています。</p>",
      ),
    assert.AssertionError,
  );
});

test("legacy mappings reject another origin, query or occupied destination", () => {
  for (const url of [
    "https://other.invalid/pages/wxr-guide",
    "https://fixture.invalid/pages/wxr-guide?p=43",
  ]) {
    assert.throws(
      () =>
        checkPaths(
          paths,
          source.items.map((x) => (x.id === "43" ? { ...x, url } : x)),
        ),
      assert.AssertionError,
    );
  }
  assert.throws(
    () => checkPaths([{ ...paths[0], to: "/category/tech/" }, paths[1]]),
    /occupied route/,
  );
});

test("exclude password-protected publish items by source ID before seeding", async () => {
  const input = readFileSync("tests/fixtures/classic.xml", "utf8").replace(
    "<wp:post_id>43</wp:post_id>",
    "<wp:post_id>43</wp:post_id><wp:post_password>synthetic</wp:post_password>",
  );
  for (const includeDrafts of [true, false]) {
    const posts = await classicPosts(includeDrafts, input);
    assert.deepEqual(
      posts.filter((x) => x.status === "publish").map((x) => x.sourceId),
      [41],
    );
  }
  checkPaths([paths[0]], inventory(input).items);
});

test("inventory fingerprints attachment text and SEO without copying private metadata", () => {
  const [post, attachment] = source.items;
  assert.equal(post.modifiedGmt, "2026-02-03 01:00:00");
  assert.equal(post.modifiedLocal, "2026-02-03 10:00:00");
  assert.equal(post.seoTitleSha256, hash("sha256", "検証用タイトル"));
  assert.equal(post.seoDescriptionSha256, hash("sha256", "検証用の説明文"));
  assert.equal(attachment.altSha256, hash("sha256", "青い長方形"));
  assert.equal(attachment.excerptSha256, hash("sha256", "図の説明"));
  assert.doesNotMatch(
    JSON.stringify(source),
    /図の説明|青い長方形|検証用の説明文/,
  );
  const xml = readFileSync("tests/fixtures/classic.xml", "utf8");
  const meta =
    "<wp:postmeta><wp:meta_value>ignore-me</wp:meta_value><wp:meta_key>_wp_attachment_image_alt</wp:meta_key></wp:postmeta>";
  assert.throws(
    () =>
      inventory(
        xml.replace(
          "</wp:postmeta></item>",
          "</wp:postmeta>" + meta + "</item>",
        ),
      ),
    /Duplicate/,
  );
  const other = inventory(
    xml.replace(
      "<wp:postmeta>",
      meta.replace("_wp_attachment_image_alt", "unknown") + "<wp:postmeta>",
    ),
  );
  assert.doesNotMatch(JSON.stringify(other), /ignore-me/);
  assert.equal(other.items[0].altSha256, undefined);
});

test("classic WXR preserves editable blocks, media references, dates and publication boundaries", async () => {
  const [post, ...rest] = await classicPosts(true);
  assert.deepEqual(source.issues, []);
  assert.deepEqual(
    rest.map((x) => x.status),
    ["publish", "draft", "private", "future", "pending"],
  );
  assert.deepEqual(
    (await classicPosts(false)).map((x) => x.sourceId),
    [41, 43],
  );
  assert.equal(post.date.toISOString(), "2026-02-01T15:15:00.000Z");
  assert.equal(source.items[0].dateLocal, "2026-02-02 00:15:00");
  assert.equal(post.modified.toISOString(), "2026-02-03T01:00:00.000Z");
  assert.deepEqual(post.categories, ["tech"]);
  assert.deepEqual(post.tags, ["example"]);
  const [heading, p, code, table, image] = post.content;
  assert.equal(heading.style, "h2");
  assert.equal(heading.children[0].text, "測定結果");
  assert.equal(p.children[1].marks[0], p.markDefs[0]._key);
  assert.equal(p.markDefs[0].href, source.items[2].url);
  assert.equal(code.code, "if (a < b) return;");
  assert.equal(table.rows[0].cells[0].isHeader, true);
  assert.equal(table.rows[1].cells[0].content[0].text, "青い図形");
  assert.equal(image.asset.url, source.items[1].attachmentUrl);
  assert.equal(image.alt, "青い長方形");
  assert.equal(post.featuredImage, image.asset.url);
  assert.equal(post.meta._yoast_wpseo_title, "検証用タイトル");
});
test("legacy paths cover public entries once and terminate at distinct canonical paths", () => {
  checkPaths(paths);
  const [a, b] = paths;
  for (const bad of [
    [a],
    [a, a, b],
    [a, b, { ...a, id: "44" }],
    [{ ...a, to: b.to }, b],
    [{ ...a, to: b.to + "/" }, b],
    [{ ...a, to: a.from.slice(0, -1) }, b],
    [
      { ...a, to: b.from },
      { ...b, to: a.from },
    ],
    [
      { ...a, to: b.from },
      { ...b, to: "/other" },
    ],
    [{ ...a, to: "//fixture.invalid" }, b],
    [{ ...a, from: "/wrong" }, b],
    [{ ...a, to: "/pages/%61bout" }, b],
  ]) {
    assert.throws(() => checkPaths(bad), assert.AssertionError);
  }
});
