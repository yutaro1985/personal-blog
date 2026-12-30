import {
  readFileSync,
  mkdtempSync,
  mkdirSync,
  copyFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import assert from "node:assert/strict";
import { convert } from "../scripts/lib/migration.mjs";
import {
  sample,
  headings,
  revised,
  withSections,
  revisedOptions,
  share,
  oldArticle,
} from "./classic.mjs";

const options = {
  origin: "https://fixture.invalid",
  uploads: "tests/fixtures",
};

const xml = readFileSync("tests/fixtures/classic.xml", "utf8");
test("Classic sections, linked pre and inert cards preserve reading order and safe destinations", async () => {
  const { entries } = await convert(sample, options);
  const blocks = entries[0].data.content;
  assert.deepEqual(
    blocks.slice(0, 12).map((b) => b.style),
    headings.flatMap((h) => [h, "normal"]),
  );
  assert.equal(blocks[12].code, "  a < b\n    ref");
  const ref = blocks[13];
  assert.equal(ref.children[0].text, "ref");
  assert.equal(
    ref.markDefs.find((m) => ref.children[0].marks.includes(m._key))?.href,
    "https://example.invalid/source",
  );
  const data = JSON.stringify(blocks);
  for (const s of [
    "https://example.invalid/source",
    "https://example.invalid/card",
    "https://news.invalid/story?a=1&b=2",
    "案内文",
    "/pages/wxr-guide#note",
    "資料",
    "商品",
    "https://shop.invalid/?a=1&b=2",
    "ブロック",
    "listItem",
    "table",
  ])
    assert.ok(data.includes(s), s);
  assert.doesNotMatch(data, /evil|javascript:|<iframe|tracking\.invalid/);
});

test("deduplicate iframe links locally without following nested frames", async () => {
  const url = "https://example.invalid/card";
  const anchor = `<a href="${url}"><strong>資料</strong></a>`;
  const input = xml.replace(
    "<h2>",
    `<iframe src="${url}" title="資料">${anchor}<a href="${url}">別名</a><iframe src="https://nested.invalid/"></iframe><p>${anchor}</p><h2>`,
  );
  const { entries } = await convert(input, options);
  const blocks = entries[0].data.content;
  const labels = blocks.flatMap(
    (b) =>
      b.children
        ?.filter((c) =>
          b.markDefs.some((m) => m.href === url && c.marks.includes(m._key)),
        )
        .map((c) => c.text) ?? [],
  );
  assert.deepEqual(labels, ["資料", "別名", "資料"]);
  assert.doesNotMatch(JSON.stringify(blocks), /nested\.invalid/);
});

function temporary(t) {
  const dir = mkdtempSync(join(tmpdir(), "wxr-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const meta = (key, value) =>
  `<wp:postmeta><wp:meta_key>${key}</wp:meta_key><wp:meta_value><![CDATA[${value}]]></wp:meta_value></wp:postmeta>`;
const pair = (key, value) =>
  `s:${key.length}:"${key}";s:${Buffer.byteLength(value)}:"${value}";`;
const original = options.origin + "/uploads/2025/09/probe.png";
const external = "https://cdn.invalid/media/probe.png";
const missing = "https://cdn.invalid/missing.jpg";
const rich = xml
  .replaceAll(options.origin + "/uploads/probe.png", original)
  .replace(
    "<excerpt:encoded>図の説明",
    meta("_wp_attached_file", "2025/09/probe.png") +
      meta(
        "_wp_attachment_metadata",
        `a:1:{${pair("file", "probe-small.png")}}`,
      ) +
      "<excerpt:encoded>図の説明",
  )
  .replace(
    '<img src="' + original + '" alt="青い長方形">',
    `<a href="${original}"><img src="${original.replace("probe.", "probe-small.")}"></a><img src="(${external}"><img src="${missing}"><img src="https://track.invalid/pixel.gif" width="1"><a href="/missing/">残す</a>`,
  )
  .replace(
    "</item>",
    meta("_aioseo_title", "新しい題") +
      meta("_aioseop_title", "古い題") +
      meta("_aioseop_description", "旧説明") +
      meta(
        "_aioseo_description",
        "#site_title #separator_sa #post_content #current_date",
      ) +
      meta(
        "_aioseop_opengraph_settings",
        `a:1:{${pair("aioseop_opengraph_settings_image", external)}}`,
      ) +
      "</item>",
  );
test("thumbnail, zoom, alt, caption, featured and share use the correct local original", async (t) => {
  const root = temporary(t);
  mkdirSync(join(root, "2025/09"), { recursive: true });
  copyFileSync("tests/fixtures/probe.png", join(root, "2025/09/probe.png"));
  const input = {
    ...options,
    uploads: root,
    external: "tests/fixtures",
    images: { [external]: "probe.png" },
    exclude: [missing],
    fixParen: true,
  };
  const {
    media,
    entries: [post],
    warnings,
  } = await convert(rich, input);
  assert.equal(media.length, 2);
  assert.equal(post.data.featured_image, media[0].url);
  assert.equal(post.seo.image, media[1].url);
  assert.equal(post.seo.title, "新しい題");
  assert.equal(post.seo.description, "画像と表の記録");
  const blocks = post.data.content;
  assert.equal(blocks[4].alt, "青い長方形");
  assert.equal(blocks[4].caption, "図の説明");
  assert.equal(blocks[4].asset.url, media[0].url);
  assert.equal(blocks[5].markDefs[0].href, media[0].url);
  assert.equal(blocks[6].asset.url, media[1].url);
  assert.equal(blocks.at(-1).markDefs[0].href, options.origin + "/missing/");
  for (const code of [
    "pixel",
    "excluded-image",
    "corrected-parenthesis",
    "unknown-link",
    "conflicting-title",
    "template-description",
  ])
    assert.ok(
      warnings.some((x) => x.reason === code),
      code,
    );
  assert.doesNotMatch(
    JSON.stringify(post),
    /cdn\.invalid|track\.invalid|#site_title/,
  );
});
test("refuses ambiguous assets, traversal, links, absent or invalid originals", async (t) => {
  const root = temporary(t);
  symlinkSync(resolve("tests/fixtures/probe.png"), join(root, "link.png"));
  writeFileSync(join(root, "invalid.png"), "fake");
  for (const path of [
    "../probe.png",
    "/abs.png",
    "link.png",
    "absent.png",
    "invalid.png",
  ]) {
    await assert.rejects(
      convert(
        xml.replace("https://fixture.invalid/uploads/probe.png", external),
        { ...options, external: root, images: { [external]: path } },
      ),
    );
  }
  await assert.rejects(
    convert(xml, {
      ...options,
      images: { [options.origin + "/uploads/probe.png"]: "probe.png" },
    }),
    /ambiguous/,
  );
});
test("public source pairing, single encoding, GMT and strict route checks", async () => {
  const encoded = encodeURIComponent("旧記録").toLowerCase();
  const input = xml
    .replace("旧記録", encoded)
    .replace(
      "<wp:post_type>page",
      "<wp:post_password>x</wp:post_password><wp:post_type>page",
    );
  const plan = await convert(input, { ...options, slugs: { 41: encoded } });
  assert.deepEqual(
    plan.entries.map((e) => e.sourceId),
    ["41"],
  );
  assert.doesNotMatch(
    JSON.stringify(plan),
    /DRAFT_ONLY_SECRET|移行実験の手引き/,
  );
  assert.deepEqual(plan.redirects, [
    {
      id: "41",
      source: "/" + encoded.toUpperCase() + "/",
      destination: "/posts/" + encoded.toUpperCase(),
    },
    {
      id: "41-original",
      source: "/" + encoded + "/",
      destination: "/posts/" + encoded.toUpperCase(),
    },
  ]);
  assert.equal(plan.entries[0].published, "2026-02-01T15:15:00.000Z");
  assert.equal(plan.entries[0].modified, "2026-02-03T01:00:00.000Z");
  assert.equal(
    (await convert(xml.replace("旧記録", "posts/classic"), options)).redirects
      .length,
    0,
  );
  for (const bad of [
    xml.replace("旧記録", "pages/wxr-guide"),
    xml.replace("旧記録", "_emdash/admin"),
    xml.replace("旧記録", "%252f"),
    xml.replace("旧記録", "a/%2e%2e/b"),
    xml
      .replace("旧記録", "a+b")
      .replace("pages/wxr-guide</link>", "a%2Bb</link>"),
    xml.replace("classic</", "%25ff</"),
    xml.replace("2026-02-01", "2026-02-31"),
    xml.replace(">43<", ">41<"),
    xml
      .replace("旧記録", "other")
      .replace("pages/wxr-guide</link>", "posts/classic</link>"),
  ])
    await assert.rejects(convert(bad, options));
});
test("private CLI emits counts only, rejects overwrite and suppresses malformed XML", (t) => {
  const cwd = temporary(t),
    config = join(cwd, "config.json"),
    wxr = join(cwd, "input.xml");
  writeFileSync(
    config,
    JSON.stringify({ ...options, uploads: resolve(options.uploads), wxr }),
  );
  writeFileSync(wxr, xml);
  const run = (name) =>
    spawnSync(
      process.execPath,
      [resolve("scripts/rehearse.mjs"), config, name, "convert"],
      { cwd, encoding: "utf8" },
    );
  const result = run("report");
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    items: 7,
    entries: 2,
    media: 1,
    redirects: 1,
    warnings: 0,
    excluded: 4,
  });
  assert.equal(run("report").status, 1);
  writeFileSync(wxr, "<secret>DRAFT_ONLY_SECRET");
  const failure = run("error");
  assert.equal(failure.status, 1);
  assert.doesNotMatch(failure.stdout + failure.stderr, /secret/i);
});

test("explicit uploads base covers absent attachment URL and query-specific mappings stay distinct", async () => {
  const input = xml
    .replace(
      /<wp:attachment_url>.*?<\/wp:attachment_url>/,
      meta("_wp_attached_file", "probe.png"),
    )
    .replace(
      "<h2>",
      `<pre>
  first</pre><img src="${external}?v=2"><h2>`,
    );
  const { entries, media, warnings } = await convert(input, {
    ...options,
    uploadsUrl: options.origin + "/uploads/",
    external: "tests/fixtures",
    images: { [external + "?v=1"]: "probe.png" },
  });
  assert.equal(media.length, 1);
  assert.equal(entries[0].data.featured_image, media[0].url);
  assert.equal(entries[0].data.content[0].code, "  first");
  assert.deepEqual(
    warnings.map((w) => w.reason),
    ["unmapped-image"],
  );
});

test("keep a shared figure caption once and resume a quote after its list", async () => {
  const { entries } = await convert(
    xml.replace(
      "<h2>",
      `<figure><img src="/uploads/probe.png"><img src="/uploads/probe.png"><figcaption>共通説明</figcaption></figure>
<blockquote><ol><li><p>前</p>
後</li></ol><cite>出典</cite></blockquote><p>引用外</p><h2>`,
    ),
    options,
  );
  const blocks = entries[0].data.content;
  assert.equal(JSON.stringify(blocks).split("共通説明").length, 2);
  const index = blocks.findIndex((b) => b.listItem);
  assert.equal(blocks[index].children.map((c) => c.text).join(""), "前\n後");
  assert.deepEqual(
    blocks.slice(index + 1, index + 3).map((b) => b.style),
    ["blockquote", "normal"],
  );
});
test("keep nested and shared captions in source order, including missing images", async () => {
  const { entries } = await convert(withSections, revisedOptions);
  const blocks = entries.find((e) => e.sourceId === "43").data.content;
  const index = blocks.findIndex((b) => b.alt === "内側");
  assert.deepEqual(
    blocks
      .slice(index, index + 5)
      .map((b) => b.caption ?? b.children?.[0].text),
    ["個別", "全体", "", "代替", "集合"],
  );
});

test("separate figure fallback text from both sides of a list item", async () => {
  const { entries } = await convert(withSections, revisedOptions);
  const blocks = entries.find((e) => e.sourceId === "43").data.content;
  const items = blocks.filter((b) => b.listItem && b.children[0].text === "前");
  assert.deepEqual(
    items.map((b) => [
      b.listItem,
      b.level,
      b.children.map((c) => c.text ?? [c._type, c.caption]),
    ]),
    [
      ["bullet", 1, ["前", "\n", "代替", ["image", ""], "集合", "\n", "後"]],
      ["bullet", 1, ["前", "\n", "集合", ["image", ""], "代替", "\n", "後"]],
      ["bullet", 1, ["前", "\n", "代替", "\n", "個別説明", "\n", "後"]],
      ["bullet", 1, ["前", "\n", "集合", ["image", ""], "後"]],
    ],
  );
});

test("keep whitespace code and omit only code with no rendered characters", async () => {
  const { entries } = await convert(withSections, revisedOptions);
  const blocks = entries.find((e) => e.sourceId === "43").data.content;
  assert.deepEqual(
    blocks.filter((b) => b._type === "code").map((b) => b.code),
    ["  first", "\n second", "   ", "\n"],
  );
});

test("flag numbering that the standard renderer cannot express", async () => {
  for (const list of [
    "<ol reversed><li>降順</li></ol>",
    '<ol type="i"><li>小文字</li></ol>',
    '<ol><li value="8">指定</li></ol>',
    '<ol start="0"><li>零</li></ol>',
    '<ol start="2147483648"><li>範囲外</li></ol>',
  ]) {
    const { warnings } = await convert(
      xml.replace("<h2>", list + "<h2>"),
      options,
    );
    assert.ok(
      warnings.some(
        (w) => w.id === "41" && w.reason === "unsupported-list-numbering",
      ),
      list,
    );
  }
});

test("safe contact links bypass image lookup and named anchors need no destination", async () => {
  const { entries, warnings } = await convert(
    xml.replace(
      "<h2>",
      `<p><a name="s"></a><a href="">空</a><a href="mailto:test@example.invalid?subject=sample">手紙</a><a href="tel:+12345">電話</a></p><h2>`,
    ),
    options,
  );
  assert.deepEqual(warnings, []);
  assert.deepEqual(
    entries[0].data.content[0].markDefs.map((m) => m.href),
    ["mailto:test@example.invalid?subject=sample", "tel:+12345"],
  );
});
test("reject unsafe contact destinations without logging them", async () => {
  for (const url of [
    "mailto:test@example.invalid%0d%0aBcc:other",
    "tel:%0A123",
    "mailto://user:pass@example.invalid",
    "javascript:alert(1)",
    "data:text/html,test",
  ]) {
    const { entries, warnings } = await convert(
      xml.replace("<h2>", `<p><a href="${url}">危険</a></p><h2>`),
      options,
    );
    assert.deepEqual(
      warnings.map((w) => w.reason),
      ["unsafe-link"],
    );
    assert.equal(entries[0].data.content[0].markDefs.length, 0);
    assert.ok(!JSON.stringify(warnings).includes(url));
  }
});

test("compare and store decoded labels for the same taxonomy slug", async () => {
  const { terms } = await convert(
    xml.replace(
      ">技術</category>",
      '><![CDATA[Q&amp;A]]></category><category domain="category" nicename="tech">Q&amp;A</category>',
    ),
    options,
  );
  assert.deepEqual(terms.category, [{ slug: "tech", label: "Q&A" }]);
});
test("keep original path spellings for exact redirects", async () => {
  const plan = await convert(revised, revisedOptions);
  assert.deepEqual(
    plan.entries.map((e) => e.from),
    ["/" + oldArticle + "/", "/a+b/"],
  );
  for (const entry of plan.entries)
    assert.ok(
      plan.redirects.some(
        (r) => r.source === entry.from && r.destination === entry.to,
      ),
    );
});
test("list code, its link and the continuation belong to one step", async () => {
  const { entries } = await convert(withSections, revisedOptions);
  const { content } = entries.find((e) => e.sourceId === "48").data;
  const items = content.filter((b) => b.listItem === "number");
  assert.deepEqual(
    items.map((b) => b.children.map((c) => c.code ?? c.text ?? c.style)),
    [
      ["開始", "  a < b\n    参照", "参照", "終了"],
      ["次"],
      ["前", "x", "h3", "後"],
      ["次"],
    ],
  );
  assert.equal(items[0].markDefs[0].href, "/pages/wxr-guide");
  assert.deepEqual(
    items[2].children[2].children.map((c) => c.text ?? c._type),
    ["図", "image", "解説"],
  );
});
test("list frames, headings and rules do not end their parent item", async () => {
  const { entries } = await convert(withSections, revisedOptions);
  const { content } = entries.find((e) => e.sourceId === "48").data;
  const items = content.filter((b) => b.listItem === "bullet");
  assert.deepEqual(
    items.map((b) =>
      b.children.map((c) => c.text ?? c.children[0].text).join(""),
    ),
    ["冒頭\n資料\n説明\n続き", "前小見出し中\n後"],
  );
});
test("a code block after a heading image stays in the same step", async () => {
  const { entries } = await convert(
    withSections.replace(
      '図<img src="/uploads/probe.png">解説',
      '<img src="/uploads/probe.png"><pre>例</pre>解説',
    ),
    revisedOptions,
  );
  const { content } = entries.find((e) => e.sourceId === "48").data;
  const step = content.find(
    (b) => b.listItem === "number" && b.children[0].text === "前",
  );
  assert.deepEqual(
    step.children[2].children.map((c) => c.code ?? c.text ?? c._type),
    ["image", "例", "解説"],
  );
});
test("paragraphs inside a quotation keep their style", async () => {
  const { entries } = await convert(withSections, revisedOptions);
  const { content } = entries.find((e) => e.sourceId === "48").data;
  assert.deepEqual(
    content.slice(-3).map((b) => b.style),
    ["blockquote", "blockquote", "normal"],
  );
});
test("empty links keep their titles and destinations inside and outside a quote", async () => {
  const { entries } = await convert(withSections, revisedOptions);
  const { content } = entries.find((e) => e.sourceId === "43").data;
  assert.deepEqual(
    content
      .slice(-2)
      .map(({ style, children: [label], markDefs }) => [
        style,
        label.text,
        markDefs.find((m) => label.marks.includes(m._key))?.href,
      ]),
    [
      ["blockquote", "出典", "https://example.invalid/ref"],
      ["normal", "関連", "https://example.invalid/out"],
    ],
  );
});
for (const attribute of ["rowspan", "colspan"]) {
  test(`linearize tables with ${attribute} instead of changing cell positions`, async () => {
    const { entries, warnings } = await convert(
      xml.replace("<td>", `<td ${attribute}="2">`),
      options,
    );
    assert.ok(warnings.some((w) => w.reason === "linearized-table"));
    const content = entries[0].data.content;
    assert.ok(!content.some((b) => b._type === "table"));
    assert.match(JSON.stringify(content), /項目.*青い図形/);
  });
}
test("a shared binary keeps each reference's alt and caption in either order", async () => {
  const attached = '<img src="/uploads/probe.png">';
  const mapped = `<img src="${external}">`;
  for (const pair of [
    [mapped, attached],
    [attached, mapped],
  ]) {
    const { entries, media } = await convert(
      xml.replace(/<img [^>]+>/, pair.join("")),
      {
        ...options,
        external: options.uploads,
        images: { [external]: "probe.png" },
      },
    );
    assert.equal(media.length, 1);
    const images = entries[0].data.content.filter((b) => b._type === "image");
    assert.deepEqual(
      images.map((i) => [i.alt, i.caption]),
      pair.map((i) => (i === attached ? ["青い長方形", "図の説明"] : ["", ""])),
    );
    assert.equal(media[0].alt, "青い長方形");
    assert.equal(media[0].caption, "図の説明");
  }
});
test("retain a PDF attachment link without opening it as an image", async (t) => {
  const uploads = temporary(t);
  copyFileSync("tests/fixtures/probe.png", join(uploads, "probe.png"));
  writeFileSync(join(uploads, "manual.pdf"), "%PDF-1.4\n%%EOF\n");
  const input = xml
    .replace(
      "</channel>",
      `<item><wp:post_id>49</wp:post_id><wp:post_type>attachment</wp:post_type>
    <wp:status>inherit</wp:status><wp:attachment_url>https://fixture.invalid/uploads/manual.pdf</wp:attachment_url></item></channel>`,
    )
    .replace(
      "<h2>",
      '<a href="/uploads/manual.pdf">手引き</a><a href="/uploads/probe.png">画像</a><h2>',
    );
  const { entries, media } = await convert(input, { ...options, uploads });
  assert.deepEqual(
    entries[0].data.content[0].markDefs.map((m) => m.href),
    [options.origin + "/uploads/manual.pdf", media[0].url],
  );
});
test("keep safe unmapped image links but honor explicit exclusions", async () => {
  const input = xml.replace(
    "<h2>",
    `<a href="${external}">原寸</a><a href="${missing}">除外</a><h2>`,
  );
  const { entries, warnings } = await convert(input, {
    ...options,
    exclude: [missing],
  });
  assert.deepEqual(
    entries[0].data.content[0].markDefs.map((m) => m.href),
    [external],
  );
  assert.deepEqual(
    warnings.map((w) => w.reason),
    ["unmapped-image", "excluded-image"],
  );
});
test("malformed escapes only warn for body links, never for source routes", async () => {
  const input = xml.replace("<h2>", '<a href="/100%">資料</a><h2>');
  const { entries, warnings } = await convert(input, options);
  assert.equal(
    entries[0].data.content[0].markDefs[0].href,
    options.origin + "/100%",
  );
  assert.equal(warnings[0].reason, "invalid-link-encoding");
  await assert.rejects(
    convert(xml.replace("旧記録", "100%"), options),
    URIError,
  );
});
test("warn about lost heading IDs and internal fragments without logging them", async () => {
  const { warnings } = await convert(withSections, revisedOptions);
  const reasons = (id) =>
    warnings.filter((w) => w.id === id).map((w) => w.reason);
  assert.ok(reasons("48").includes("heading-id-not-preserved"));
  assert.ok(reasons("48").includes("unverified-fragment"));
  assert.ok(reasons("41").includes("unverified-fragment"));
  assert.doesNotMatch(JSON.stringify(warnings), /節|%E7%AF%80|#note/);
});
test("separate div blocks inside a table cell", async () => {
  const { entries, warnings } = await convert(
    xml.replace(
      "<h2>",
      "<table><tr><td><div>甲</div><div>乙</div></td></tr></table><h2>",
    ),
    options,
  );
  assert.deepEqual(
    entries[0].data.content.slice(0, 2).map((b) => b.children?.[0].text),
    ["甲", "乙"],
  );
  assert.ok(warnings.some((w) => w.reason === "linearized-table"));
});
for (const [cell, expected, ...extraWarnings] of [
  ["<td><h2>1</h2><h2>23</h2></td>", ["1", "23"]],
  [
    '<th>前<h6 id="s">節</h6>後</th>',
    ["前", "節", "後"],
    "heading-id-not-preserved",
  ],
  ["<td>前<section><h1>節</h1></section>後</td>", ["前", "節", "後"]],
]) {
  test(`keep heading boundaries in ${cell}`, async () => {
    const { entries, warnings } = await convert(
      xml.replace("<h2>", `<table><tr>${cell}</tr></table><h2>`),
      options,
    );
    const blocks = entries[0].data.content.slice(0, expected.length);
    assert.deepEqual(
      blocks.map((b) => (b.children ?? b.rows[0].cells[0].content)[0].text),
      expected,
    );
    assert.deepEqual(
      warnings.map((w) => w.reason),
      ["linearized-table", ...extraWarnings],
    );
  });
}
test("warn once per lost heading ID in both plain and linearized tables", async () => {
  for (const extra of ["", '<a href="/pages/wxr-guide">続き</a>']) {
    const table = `<table><tr><td><h2 id="s">節</h2>${extra}</td></tr></table>`;
    const { entries, warnings } = await convert(
      xml.replace(/<table>.*?<\/table>/, table),
      options,
    );
    assert.deepEqual(
      warnings
        .filter((w) => w.reason === "heading-id-not-preserved")
        .map((w) => w.id),
      ["41"],
    );
    if (!extra) {
      const block = entries[0].data.content.find((b) => b._type === "table");
      assert.equal(block.rows[0].cells[0].content[0].text, "節");
    }
  }
});
test("redirect a decomposed legacy path without hiding NFC collisions", async () => {
  const { redirects } = await convert(withSections, revisedOptions);
  assert.equal(
    redirects.find((r) => r.source === "/posts/cafe%CC%81")?.destination,
    "/posts/caf%C3%A9",
  );
  await assert.rejects(
    convert(
      withSections.replace("/a+b/</link>", "/posts/caf%C3%A9</link>"),
      revisedOptions,
    ),
    /duplicate route/,
  );
});
test("paragraph lists retain nesting and use one marker per item", async () => {
  const { entries } = await convert(revised, revisedOptions);
  assert.deepEqual(
    entries[0].data.content
      .filter((b) => b.listItem)
      .map((b) => [
        b.listItem,
        b.level,
        b.children
          .map((c) => c.text)
          .join("")
          .trim(),
      ]),
    [
      ["number", 1, "手順甲"],
      ["bullet", 2, "補足甲"],
      ["bullet", 2, "補足乙"],
      ["number", 1, "手順乙"],
      ["bullet", 1, "親続き"],
      ["bullet", 1, "兄弟"],
      ["bullet", 1, "項目甲"],
      ["bullet", 1, "項目乙"],
      ["number", 1, "A"],
      ["number", 1, ""],
      ["number", 1, "B"],
      ["bullet", 1, "先頭"],
      ["bullet", 1, ""],
      ["number", 2, ""],
      ["bullet", 3, "孫"],
      ["number", 2, "次の子"],
      ["bullet", 1, "末尾"],
      ["number", 1, "前置き\n手順丙"],
      ["number", 1, "引用前\n発言\n出典\n引用後"],
      ["number", 1, "表前\n見本\n資料図版補足\n表後"],
      ["number", 1, "除外前代替除外後"],
      ["number", 1, "画像前画像後"],
      ["number", 1, "前\n後"],
      ["number", 1, "次"],
      ["number", 1, "表頭\n表末"],
      ["number", 1, "始補足文終"],
      ["number", 1, "最終手順"],
    ],
  );
});
test("list figures carry their caption once and pixels keep only nonempty alt", async () => {
  const { entries } = await convert(revised, revisedOptions);
  const items = entries[0].data.content.filter((b) => b.listItem);
  const figure = items.find((b) => b.children[0].text === "画像前");
  assert.equal(
    figure.children.find((c) => c._type === "image").caption,
    "図の説明",
  );
  assert.equal(JSON.stringify(figure).split("図の説明").length, 2);
  const pixels = items.find((b) => b.children[0].text === "始");
  assert.deepEqual(
    pixels.children.map((c) => c.text),
    ["始", "補足文", "終"],
  );
});
test("exclude requires absolute HTTP(S) URLs without credentials", async () => {
  for (const raw of [
    "/relative",
    "ftp://cdn.invalid/file",
    "https://user@cdn.invalid/file",
    "https://:pass@cdn.invalid/file",
  ])
    await assert.rejects(
      convert(xml, { ...options, exclude: [raw] }),
      /invalid image exclusion/,
    );
});
test("exclude matches mapped images across fragment and escape case changes", async () => {
  const { entries, warnings } = await convert(revised, {
    ...revisedOptions,
    external: "tests/fixtures",
    images: { [revisedOptions.exclude[0]]: "probe.png" },
  });
  assert.ok(warnings.some((w) => w.reason === "excluded-image"));
  const blocks = entries[0].data.content;
  assert.equal(blocks.filter((b) => b._type === "image").length, 2);
  assert.ok(blocks.some((b) => b.children?.[0].text === "除外した図の説明"));
});
test("warnings omit queries and fragments without changing links", async () => {
  const input = revised.replace(
    "ブロック",
    '<a href="/missing?sig=hidden">別</a><a href="/other#fragment">他</a>',
  );
  const { entries, warnings } = await convert(input, revisedOptions);
  assert.deepEqual(
    warnings
      .filter((w) => w.url && w.id === "41")
      .map(({ reason, url }) => [reason, url]),
    [
      ["unknown-link", "https://fixture.invalid/missing"],
      ["unknown-link", "https://fixture.invalid/other"],
      ["unmapped-image", "https://cdn.invalid/no.png"],
      ["excluded-image", "https://cdn.invalid/drop%2f.png"],
      ["excluded-image", "https://cdn.invalid/drop%2f.png"],
      ["unmapped-image", "https://cdn.invalid/unknown.png"],
    ],
  );
  assert.doesNotMatch(JSON.stringify(warnings), /hidden|#fragment/);
  assert.match(JSON.stringify(entries[0].data.content), /missing\?sig=hidden/);
});
test("decorative alt and omitted image captions survive conversion", async () => {
  const { entries } = await convert(
    revised.replace(' alt="青い長方形"', ""),
    revisedOptions,
  );
  const blocks = entries[0].data.content;
  assert.deepEqual(
    blocks.filter((b) => b._type === "image").map((b) => b.alt),
    ["", "青い長方形"],
  );
  for (const caption of ["除外した図の説明", "未対応の図の説明"])
    assert.equal(JSON.stringify(blocks).split(caption).length, 2);
});
test("page thumbnail stays separate from its social image", async (t) => {
  const external = temporary(t);
  copyFileSync("tests/fixtures/probe.png", join(external, "social.png"));
  const { entries, media } = await convert(revised, {
    ...revisedOptions,
    external,
    images: { [share]: "social.png" },
  });
  assert.equal(entries[1].data.featured_image, media[0].url);
  assert.equal(entries[1].seo.image, media[1].url);
  assert.notEqual(media[0].url, media[1].url);
});
test("SEO numbers and hashtags remain literal unless mixed with templates", async () => {
  for (const token of [
    "",
    "#post_title",
    "%post_title%",
    "#site_title",
    "#separator_sa",
    "#post_content",
    "#current_date",
    "%%title%%",
  ]) {
    const { entries } = await convert(
      xml.replace(
        "</item>",
        meta("_aioseo_title", "連載 #1 #JavaScript #AWS " + token) + "</item>",
      ),
      options,
    );
    assert.equal(
      entries[0].seo.title,
      token ? entries[0].data.title : "連載 #1 #JavaScript #AWS",
    );
  }
});
