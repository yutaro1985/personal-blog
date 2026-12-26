import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { classicPosts } from "./classic.mjs";

const xml = readFileSync("tests/fixtures/classic.xml","utf8");
const headings = ["h1","h2","h3","h4","h5","h6"];
const sample = xml.replace("<h2>測定結果</h2>",`<p><div class="section">${headings.map(tag=>`<${tag}>章<a href="/pages/wxr-guide">次</a></${tag}><p>文`).join("")}</div></p>
<pre><span>  a &lt; b</span>
    <a href="https://example.invalid/source">ref</a></pre>
<iframe title="資料" src="https://example.invalid/card"></iframe>
<noscript><table><tr><td><a href="https://shop.invalid/?a=1&amp;b=2">商品</a></td></tr></table></noscript>
<script>evil()</script><a onclick="evil()" href="javascript:evil()">危険</a>
<!-- wp:paragraph --><p>ブロック</p><!-- /wp:paragraph --><ul><li>項目</li></ul>`);
test("Classic sections, linked pre and inert cards preserve reading order and safe destinations",async()=>{
 const [post]=await classicPosts(false,sample);
 const blocks=post.content;
 assert.deepEqual(blocks.slice(0,12).map(b=>b.style),headings.flatMap(h=>[h,"normal"]));
 assert.equal(blocks[12].code,"  a < b\n    ref");
 const data=JSON.stringify(blocks);
 for(const s of ["https://example.invalid/source","https://example.invalid/card","資料","商品","https://shop.invalid/?a=1&b=2","ブロック","listItem","table"])assert.ok(data.includes(s),s);
 assert.doesNotMatch(data,/evil|javascript:|<iframe/);
});
