# subtwin.stream

The small public site for Subtwin: a landing page, the privacy policy and a 404 page.
It runs as a Cloudflare Worker with static assets on the `subtwin.stream` zone.

- `public/` holds the pages. Plain HTML, CSS and a tiny demo script: no cookies, no analytics, no third-party requests.
- `worker.js` redirects `www.` to the bare domain and adds security headers.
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
