import { parseFragment } from "parse5";

const attr = (node, name) => node.attrs?.find((a) => a.name === name)?.value;
const children = (node) => node.childNodes ?? [];
const significant = (node) => node.tagName || node.value?.trim();
function following(node, includeBreak = false) {
  const siblings = children(node.parentNode);
  return siblings
    .slice(siblings.indexOf(node) + 1)
    .find((c) => significant(c) || (includeBreak && c.value?.includes("\n")));
}
function text(node, inspect) {
  if (node.nodeName === "#text") return node.value;
  if (node.tagName === "br") return "\n";
  if (/^(script|style|template|iframe)$/.test(node.tagName)) return "";
  inspect?.(node);
  return children(node)
    .map((child) => text(child, inspect))
    .join("");
}
export const plain = (html) => text(parseFragment(html ?? "")).trim();
const decorators = new Map(
  Object.entries({
    strong: "strong",
    b: "strong",
    i: "em",
    em: "em",
    code: "code",
    s: "strike-through",
  }),
);

export async function body(html, { link, image, warn }) {
  const out = [];
  let seq = 0;
  const key = () => String(++seq);
  const block = (style = "normal") => ({
    _type: "block",
    _key: key(),
    style,
    children: [],
    markDefs: [],
  });
  let current = block();
  function flush(next = block()) {
    if (current.listItem && !current.children.length) span("");
    if (
      current.listItem ||
      current.children.some((c) => c._type !== "span" || c.text.trim())
    )
      out.push(current);
    current = next;
  }
  let pendingBreakAfter;
  function figureBoundary() {
    const last = current.children.findLast(
      (c) => c._type !== "span" || /[^ \t]/.test(c.text),
    );
    pendingBreakAfter = last?.text?.trim()
      ? current.children.at(-1)
      : undefined;
  }
  function span(value, { href, marks = [], quote } = {}) {
    if (value == null) return;
    if (pendingBreakAfter && current.children.at(-1) === pendingBreakAfter) {
      if (/^[ \t]*$/.test(value)) return;
      pendingBreakAfter = undefined;
      if (!/^[ \t]*\n/.test(value)) separate();
    }
    if (quote && !current.listItem && current.style === "normal")
      current.style = "blockquote";
    if (href) {
      const id = key();
      current.markDefs.push({ _key: id, _type: "link", href });
      marks = [...marks, id];
    }
    current.children.push({ _type: "span", _key: key(), text: value, marks });
  }
  function checkHeading(node) {
    if (/^h[1-6]$/.test(node.tagName) && attr(node, "id"))
      warn("heading-id-not-preserved");
  }
  function separate() {
    const last = current.children.at(-1);
    if (
      last &&
      last._type !== "@list" &&
      !/\n[ \t]*$/.test(last.text) &&
      current.children.some((c) => c._type === "image" || c.text?.trim())
    )
      span("\n");
  }
  async function walk(n, ctx = {}) {
    const tag = n.tagName;
    const visit = async (context = ctx) => {
      for (const child of children(n)) await walk(child, context);
    };
    if (n.nodeName === "#text") return span(n.value, ctx);
    if (!tag) return visit();
    if (/^(script|style|embed|object|svg|math|template|audio|video)$/.test(tag))
      return warn("discarded-" + tag);
    if (n.attrs.some((a) => /^on/i.test(a.name))) warn("discarded-event");
    checkHeading(n);
    const embedded = current.listItem || /^h[1-6]$/.test(current.style);
    if (tag === "br") return span("\n", ctx);
    if (tag === "iframe") {
      const boundary = embedded ? separate : flush;
      const seen = new Set();
      function emit(label, href) {
        const value = label.trim() || href;
        if (!value) return;
        const pair = JSON.stringify([value, href]);
        if (href && seen.has(pair)) return;
        if (href) seen.add(pair);
        boundary();
        span(value, { href });
        boundary();
      }
      const src = await link(attr(n, "src"));
      emit(attr(n, "title") || src || "iframe", src);
      // parse5 treats iframe contents as raw text. Read the fallback once, never as another embed.
      const fallback = parseFragment(
        children(n)
          .map((c) => c.value)
          .join(""),
      );
      const parts = [{ label: "" }];
      const stack = [{ node: fallback }];
      while (stack.length) {
        const { node, anchor } = stack.pop();
        if (
          /^(iframe|script|style|template|svg|math|object|embed|audio|video|img|noscript)$/.test(
            node.tagName,
          )
        )
          continue;
        if (node.nodeName === "#text" || node.tagName === "br") {
          (anchor ?? parts.at(-1)).label += node.value ?? "\n";
          continue;
        }
        let target = anchor;
        if (node.tagName === "a") {
          target = { label: "", node };
          parts.push(target, { label: "" });
        }
        for (let i = children(node).length - 1; i >= 0; i--)
          stack.push({ node: children(node)[i], anchor: target });
      }
      for (const { node, label } of parts) {
        if (node)
          emit(
            label.trim() || attr(node, "title") || "",
            await link(attr(node, "href")),
          );
        else emit(label);
      }
      return warn("iframe-as-link");
    }
    if (tag === "pre") {
      if (!embedded) flush();
      const code = text(n);
      if (code)
        (embedded ? current.children : out).push({
          _key: key(),
          _type: "code",
          code,
        });
      async function links(el) {
        if (el.tagName === "a") {
          const href = await link(attr(el, "href"));
          if (href) {
            span(text(el) || href, { href });
            if (!embedded) flush();
          }
        }
        for (const child of children(el)) await links(child);
      }
      await links(n);
      return;
    }
    if (tag === "img") {
      const alt = attr(n, "alt");
      if (["width", "height"].some((k) => /^0*1(?:px)?$/.test(attr(n, k)))) {
        if (alt?.trim()) span(alt, ctx);
        return warn("pixel");
      }
      const asset = await image(attr(n, "src"));
      if (!embedded) flush();
      const linkedFigure = asset && ctx.href && ctx.caption !== undefined;
      if (asset)
        (embedded ? current.children : out).push({
          _type: "image",
          _key: key(),
          asset: { _type: "reference", _ref: asset.id, url: asset.url },
          alt: alt ?? asset.alt,
          caption: ctx.caption ?? asset.caption,
          ...(linkedFigure && { link: ctx.href }),
        });
      if (ctx.href && !linkedFigure)
        span(alt || asset?.alt || attr(n, "title") || ctx.href, ctx);
      else if (!asset && alt) span(alt);
      if (!embedded) flush();
      return;
    }
    if (tag === "a") {
      const href = await link(attr(n, "href"));
      if (!children(n).length && href)
        return span(attr(n, "title") || href, { ...ctx, href });
      return visit({ ...ctx, href });
    }
    if (tag === "figure") {
      const parts = children(n).filter(significant);
      const caption = parts.find((c) => c.tagName === "figcaption");
      if (caption) {
        if (embedded) figureBoundary();
        const media = parts[0];
        const images =
          media.tagName === "a" ? children(media).filter(significant) : [media];
        if (
          parts.length === 2 &&
          parts[1] === caption &&
          images.length === 1 &&
          images[0].tagName === "img" &&
          !children(caption).some((c) => c.tagName)
        ) {
          const target = embedded ? current.children : out;
          const start = target.length;
          await walk(media, { ...ctx, caption: text(caption) });
          if (!target.slice(start).some((b) => b._type === "image"))
            await walk(caption, ctx);
        } else {
          if (!embedded) flush();
          await visit({ ...ctx, caption: "" });
          if (!embedded) flush();
        }
        if (embedded) figureBoundary();
        return;
      }
    }
    if (current.listItem && /^h[1-6]$/.test(tag)) {
      const parent = current;
      current = block(tag);
      await visit();
      parent.children.push(current);
      current = parent;
      return;
    }
    if (
      embedded &&
      /^(p|hr|table|tr|th|td|blockquote|figure|figcaption|div|section|article|noscript)$/.test(
        tag,
      )
    ) {
      if (tag === "table") warn("linearized-table");
      const boundary = tag === "figcaption" ? figureBoundary : separate;
      boundary();
      await visit();
      if (tag !== "p") return boundary();
      const next = following(n, true);
      if (
        next &&
        !/^(ol|ul)$/.test(next.tagName) &&
        !/^[ \t]*\n/.test(text(next))
      )
        separate();
      return;
    }
    if (tag === "table") {
      flush();
      const rows = [];
      function collect(el) {
        if (el.tagName === "tr") rows.push(el);
        else if (el === n || el.tagName !== "table")
          children(el).forEach(collect);
      }
      collect(n);
      function complex(el) {
        return (
          /^(a|img|noscript|pre|iframe|caption|p|div|ul|ol)$/.test(
            el.tagName,
          ) ||
          (/^h[1-6]$/.test(el.tagName) &&
            (!/^(td|th)$/.test(el.parentNode.tagName) ||
              children(el.parentNode).filter(significant).length > 1)) ||
          (/^(td|th)$/.test(el.tagName) &&
            el.attrs.some(
              (a) => /^(rowspan|colspan)$/.test(a.name) && a.value !== "1",
            )) ||
          (el !== n && el.tagName === "table") ||
          children(el).some(complex)
        );
      }
      if (rows.length && !complex(n)) {
        const table = {
          _type: "table",
          _key: key(),
          rows: rows.map((row) => ({
            _type: "tableRow",
            _key: key(),
            cells: children(row)
              .filter((c) => ["td", "th"].includes(c.tagName))
              .map((c) => ({
                _type: "tableCell",
                _key: key(),
                isHeader: c.tagName === "th",
                content: [
                  { _type: "span", _key: key(), text: text(c, checkHeading) },
                ],
              })),
          })),
        };
        table.hasHeaderRow = table.rows[0].cells.some((c) => c.isHeader);
        out.push(table);
        return;
      }
      warn("linearized-table");
    }
    if (decorators.has(tag))
      return visit({
        ...ctx,
        marks: [...(ctx.marks ?? []), decorators.get(tag)],
      });
    if (tag === "ul" || tag === "ol") {
      const listItem = tag === "ol" ? "number" : "bullet";
      const level = (ctx.level ?? 0) + 1;
      let numbering;
      if (tag === "ol") {
        const raw = attr(n, "start")?.trim() ?? "1";
        const start = /^\+?\d+$/.test(raw) ? Number(raw) : 0;
        const valid = start >= 1 && start <= 2147483647;
        if (
          !valid ||
          /^[aAiI]$/.test(attr(n, "type")) ||
          attr(n, "reversed") != null ||
          children(n).some(
            (c) => c.tagName === "li" && attr(c, "value") != null,
          )
        )
          warn("unsupported-list-numbering");
        numbering = { listId: key(), listStart: valid ? start : 1 };
      }
      // Only a direct trailing sublist can close its parent item.
      const inline =
        embedded &&
        (ctx.inline || n.parentNode.tagName !== "li" || !!following(n));
      const parent = current;
      if (inline) current = block();
      else flush();
      const start = out.length;
      await visit({ ...ctx, listItem, level, inline, numbering });
      flush();
      if (inline) {
        current = parent;
        const items = out.splice(start);
        if (items.length)
          current.children.push({
            _type: "@list",
            _key: key(),
            listItem,
            level,
            mode: "html",
            start: numbering?.listStart,
            children: items,
          });
      }
      return;
    }
    if (
      /^(h[1-6]|div|section|p|figure|figcaption|blockquote|li|tr|td|th|article|hr|noscript)$/.test(
        tag,
      )
    ) {
      flush(block(/^h[1-6]$/.test(tag) ? tag : "normal"));
      if (tag === "li")
        Object.assign(current, {
          listItem: ctx.listItem ?? "bullet",
          level: ctx.level ?? 1,
          ...ctx.numbering,
        });
      await visit(tag === "blockquote" ? { ...ctx, quote: true } : ctx);
      flush();
      return;
    }
    await visit();
  }
  await walk(parseFragment(html, { scriptingEnabled: false }));
  flush();
  return out;
}
