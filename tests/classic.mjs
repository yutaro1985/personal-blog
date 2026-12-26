import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { wxrSource } from "emdash";
import { inventory } from "../scripts/lib/inventory.mjs";

const xml = readFileSync("tests/fixtures/classic.xml", "utf8");
export const source = inventory(xml);
export function classicPosts(includeDrafts) {
  return Array.fromAsync(
    wxrSource.fetchContent(
      { type: "file", file: new File([xml], "classic.xml") },
      { postTypes: ["post", "page"], includeDrafts },
    ),
  );
}

export const paths = [
  { id: "41", from: "/旧記録/", to: "/posts/classic" },
  { id: "43", from: "/pages/about", to: "/pages/about" },
];

export function checkPaths(rows) {
  const expected = new Map(
    source.items
      .filter((x) => x.status === "publish" && !x.passwordProtected)
      .map((x) => [x.id, decodeURI(new URL(x.url).pathname)]),
  );
  const destinations = new Set();
  // EmDash also looks up the alternate trailing-slash spelling.
  const key = (path) => path.replace(/\/$/, "");
  const originals = new Set([...expected.values()].map(key));
  assert.equal(originals.size, expected.size);
  for (const { id, from, to } of rows) {
    assert.equal(expected.get(id), from);
    assert.ok(expected.delete(id));
    assert.match(to, /^\/[\p{L}\p{N}_-]+(?:\/[\p{L}\p{N}_-]+)*\/?$/u);
    assert.ok(from === to || !originals.has(key(to)), "redirect chain or loop");
    assert.ok(!destinations.has(key(to)), "duplicate canonical");
    destinations.add(key(to));
  }
  assert.equal(expected.size, 0, "unmapped public URL");
}
