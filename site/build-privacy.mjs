// Renders PRIVACY.md into public/privacy.html with the site's look.
// Usage: node build-privacy.mjs [path/to/PRIVACY.md]   (needs `npm i marked`)
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { marked } from "marked";

const here = dirname(fileURLToPath(import.meta.url));
const src = process.argv[2] || join(here, "..", "PRIVACY.md");
const md = readFileSync(src, "utf8");
const body = marked.parse(md)
  .replace(/<a href="(https?:[^"]+)"/g, '<a href="$1" rel="noopener"')
  .replace(/(?<!["/>])(https:\/\/[^\s<)]+[^\s<).,;:])/g, '<a href="$1" rel="noopener">$1</a>');

const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Privacy policy · Subtwin</title>
<meta name="description" content="Subtwin privacy policy: no accounts, no tracking. What the browser extension, the Android app, the website and the feedback email handle, and why.">
<link rel="canonical" href="https://subtwin.stream/privacy">
<meta name="theme-color" content="#120e26">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Subtwin">
<meta property="og:title" content="Privacy policy · Subtwin">
<meta property="og:description" content="No accounts, no tracking. What the browser extension, the Android app, the website and the feedback email handle, and why.">
<meta property="og:url" content="https://subtwin.stream/privacy">
<meta property="og:image" content="https://subtwin.stream/og.png?v=2">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:image" content="https://subtwin.stream/og.png?v=2">
<link rel="stylesheet" href="/style.css">
</head>
<body>
<header class="top">
  <a class="brand" href="/" aria-label="Subtwin home"><img src="/favicon.svg" alt="" width="32" height="32"><span>Subtwin</span></a>
  <nav><a href="/#features">Features</a><a href="/#contact">Contact</a><a class="pill" href="/#support">Support</a></nav>
</header>
<main class="doc">
${body}
</main>
<footer><p>© 2026 Subtwin · <a href="/">Home</a> · <a href="mailto:hello@subtwin.stream">hello@subtwin.stream</a></p></footer>
</body>
</html>
`;
writeFileSync(join(here, "public", "privacy.html"), html);
console.log("wrote public/privacy.html from", src);
