/** Local PoC only. This is not a staging authentication mechanism. */
export function localOnly(url) {
  if (/\/_emdash\/api\/(?:setup|auth)\/dev-bypass\/?$/.test(url.pathname))
    return false;
  return (
    url.protocol === "http:" &&
    ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
  );
}
export function collectionError(error) {
  if (
    !error.message.startsWith(
      "Failed to load collection: Invalid pagination cursor:",
    )
  )
    throw error;
  return new Response("ページ送りの指定が正しくありません。", { status: 400 });
}
export function protectResponse(response) {
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "private, no-store");
  headers.set("CDN-Cache-Control", "no-store");
  headers.set("X-Robots-Tag", "noindex, nofollow, noarchive");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("X-Content-Type-Options", "nosniff");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
