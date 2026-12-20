// subtwin.stream: serves the static site, sends www. to the bare domain,
// gives every page one URL and adds security headers. (Headers live here,
// not in a _headers file, because Chrome refuses to load an extension folder
// that holds files starting with "_".)
const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "X-Frame-Options": "DENY",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  "Content-Security-Policy":
    "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "Strict-Transport-Security": "max-age=31536000",
};

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.hostname.startsWith("www.")) {
      url.hostname = url.hostname.slice(4);
      return Response.redirect(url.toString(), 301);
    }
    // One URL per page, for search engines: /index.html, /privacy.html and
    // /privacy/ move for good (301) to / and /privacy. The assets layer alone
    // answers these with a temporary 307. The query string is kept.
    const path = url.pathname;
    let clean = path;
    if (clean.endsWith("/index.html")) clean = clean.slice(0, -"index.html".length);
    else if (clean.endsWith(".html")) clean = clean.slice(0, -".html".length);
    if (clean.length > 1 && clean.endsWith("/")) clean = clean.replace(/\/+$/, "") || "/";
    if (clean !== path) {
      url.pathname = clean;
      return Response.redirect(url.toString(), 301);
    }
    const res = await env.ASSETS.fetch(request);
    // The 404 page opened by its own name is still "not found", not a page.
    const status = path === "/404" ? 404 : res.status;
    const out = new Response(res.body, { status, headers: res.headers });
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) out.headers.set(k, v);
    return out;
  },
};
