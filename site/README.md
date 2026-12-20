# subtwin.stream

The small public site for Subtwin: a landing page, the privacy policy and a 404 page.
It runs as a Cloudflare Worker with static assets on the `subtwin.stream` zone.

- `public/` holds the pages. Plain HTML, CSS and a tiny demo script: no cookies, no analytics, no third-party requests.
- `worker.js` redirects `www.` to the bare domain, sends `/page.html`, `/index.html` and trailing slashes to the clean URL with a permanent 301 (the assets layer alone would answer 307), answers `/404` with a real 404 status and adds security headers.
- `build-privacy.mjs` renders `../PRIVACY.md` into `public/privacy.html`. Run it after the policy changes.

## Deploy

```sh
cd site
npm i wrangler marked
node build-privacy.mjs
CLOUDFLARE_API_TOKEN=... CLOUDFLARE_ACCOUNT_ID=... npx wrangler deploy
```

## Set up outside this folder (Cloudflare dashboard or API)

- Email Routing is on, with a catch-all rule: any address at `subtwin.stream` (bugs@, ideas@, hello@, ...) forwards to the developer's inbox.
- DNS: MX, SPF and DKIM records from Email Routing, plus `_dmarc` with `p=none`.
- Always Use HTTPS is on.
- A configuration rule turns off Cloudflare Web Analytics (RUM) and Zaraz for the whole zone, because the site promises no analytics.

## Search engines

- `robots.txt` allows everything and points to `sitemap.xml`. Update `<lastmod>` there when a page changes.
- The home page has a canonical URL, Open Graph and Twitter tags (`og.png`, 1200x630, the link preview image). Its source is `og/og.html`: change it there and run `node og/render.mjs` (Playwright, Inter, `npm i @fontsource/noto-sans-sc`), then bump the `?v=` on the image URLs so WhatsApp, Telegram and others fetch the new one. The privacy page carries the same preview tags, and JSON-LD for WebSite, SoftwareApplication and the FAQ. The FAQ JSON-LD must match the visible FAQ text.
- IndexNow: the key file `public/<key>.txt` lets us ping Bing, Yandex and others after a change:
  `curl -X POST https://api.indexnow.org/indexnow -H 'Content-Type: application/json' -d '{"host":"subtwin.stream","key":"<key>","urlList":["https://subtwin.stream/"]}'`
- Google Search Console needs the owner's Google account: add a Domain property for `subtwin.stream`, put its `google-site-verification` TXT record in Cloudflare DNS, then submit `https://subtwin.stream/sitemap.xml`.
