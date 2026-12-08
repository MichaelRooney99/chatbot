# AI Chat

A general-purpose AI chat assistant at **[chat.michaelrooney.dev](https://chat.michaelrooney.dev)**.

React + TypeScript front end on GitHub Pages; a Cloudflare Worker at `/api/*` on the same domain calls Cloudflare Workers AI. There are no API keys in the browser, and conversations are never stored.

## How it fits together

```
chat.michaelrooney.dev  (proxied through Cloudflare)
 ├─ /*      → GitHub Pages (this repo's Vite build)
 └─ /api/*  → Cloudflare Worker (worker/) → Workers AI
```

Because the page and the API share one origin, the browser never makes a cross-origin request, so the Worker sends no CORS headers at all.

## Protecting a public AI endpoint

An open AI endpoint gets found and drained, so every chat request passes these checks in the Worker, cheapest first:

1. **Size limit:** bodies over 20 KB are rejected before parsing.
2. **Per-IP rate limit:** 10 requests a minute, keyed on the IP Cloudflare's edge reports (not a client-supplied header).
3. **Shape validation:** only `user`/`assistant` roles, so visitors can't replace the system prompt. Messages are capped at 1,000 characters, and only the last 10 are sent to the model.
4. **Turnstile:** Cloudflare's bot check, verified server-side on every request. Tokens are single-use and must come from this hostname. The page fetches a fresh token after every message.
5. **Model call:** replies capped at 400 tokens. Workers AI's free daily allowance is a hard ceiling; when it runs out the page says so instead of failing silently.

Visitors see short, generic error messages; the real cause is logged in the Worker (`npx wrangler tail`).

## Running it

```bash
npm install
npm run dev     # front end on localhost; /api is proxied to the live Worker
npm run build
```

Turnstile only issues valid tokens on `chat.michaelrooney.dev`, so chats from localhost return 403 by design. Local dev is for layout work; real chats are tested on the live site.

The front end deploys on every push to `main` (`.github/workflows/deploy.yml`). The Worker deploys separately:

```bash
cd worker
npx wrangler deploy
```

## Config

| Where | What |
|---|---|
| `.env` | `VITE_TURNSTILE_SITE_KEY`: public by design |
| `worker/wrangler.toml` | AI binding, rate limit, `MODEL` |
| Worker secret | `TURNSTILE_SECRET`, set with `npx wrangler secret put` |
