# AI Chat

A general-purpose AI chat assistant at **[chat.michaelrooney.dev](https://chat.michaelrooney.dev)**.

React + TypeScript front end on GitHub Pages; a Cloudflare Worker at `/api/*` on the same domain calls Cloudflare Workers AI. There are no API keys in the browser, and conversations are never stored.

**Portfolio mode** answers questions about [michaelrooney.dev](https://michaelrooney.dev) using retrieval-augmented generation: the site is split into chunks, embedded, and stored in Cloudflare Vectorize; each question pulls the closest chunks plus a site overview, and the model answers only from them, citing the pages it used. Questions the site doesn't cover, including personal ones, get "the site doesn't cover this" rather than a guess. The index refreshes automatically after each portfolio deploy, re-embedding only the passages that changed.

## How it fits together

```
chat.michaelrooney.dev  (proxied through Cloudflare)
 ├─ /*      → GitHub Pages (this repo's Vite build)
 └─ /api/*  → Cloudflare Worker (worker/) → Workers AI
```

Because the page and the API share one origin, the browser never makes a cross-origin request, so the Worker sends no CORS headers at all.

| Folder | What it is | Deploys by |
|---|---|---|
| `/` (`src/`, `index.html`) | React + TypeScript front end | GitHub Actions → Pages, on push to `main` |
| `worker/` | Cloudflare Worker: validation, rate limit, Turnstile, model call | `npx wrangler deploy` |
| `indexer/` | Builds the portfolio-mode search index from the site's sitemap | `indexer.yml`: after each portfolio deploy, twice weekly, or manually |

## Protecting a public AI endpoint

An open AI endpoint gets found and drained, so every chat request passes these checks in the Worker, cheapest first:

1. **Size limit:** bodies over 20 KB are rejected before parsing.
2. **Per-IP rate limit:** 10 requests a minute, keyed on the IP Cloudflare's edge reports (not a client-supplied header).
3. **Shape validation:** only `user`/`assistant` roles, so visitors can't replace the system prompt. Messages are capped at 1,000 characters, and only the last 10 are sent to the model.
4. **Turnstile:** Cloudflare's bot check, verified server-side on every request. Tokens are single-use and must come from this hostname. The page fetches a fresh token after every message.
5. **Model call:** generation capped at 1,500 tokens. Workers AI's free daily allowance is a hard ceiling; when it runs out the page says so instead of failing silently.

Visitors see short, generic error messages; the real cause is logged in the Worker (`npx wrangler tail`).

## Model

`@cf/google/gemma-4-26b-a4b-it`, set as `MODEL` in `worker/wrangler.toml` so it can be swapped without a code change. The Worker accepts both response shapes Workers AI models use (`response` and OpenAI-style `choices`).

Two things learned the hard way:

- **Models get retired.** The first choice, `@cf/meta/llama-3.1-8b-instruct-fp8`, was deprecated on 2026-11-20 and every call failed with error 5028. The visitor-facing error stayed generic; `wrangler tail` showed the real reason.
- **Reasoning models spend the budget before answering.** Gemma 4 reasons first; with a 400-token cap, broader questions used it all on reasoning and returned an empty reply. The cap is now 1,500 and the request asks the chat template to skip thinking. Empty replies log `finish_reason` and token usage so the cause is visible.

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

The indexer's dry run fetches every page in the portfolio sitemap and writes the chunks to `indexer/out/` for review without uploading anything:

```bash
cd indexer
npm install
npm run dry-run
```

## Config

| Where | What |
|---|---|
| `.env.local` (local, gitignored) + GitHub Actions variable | `VITE_TURNSTILE_SITE_KEY`: public by design, kept out of git anyway |
| `worker/wrangler.toml` | AI binding, rate limit, `MODEL` |
| Worker secret | `TURNSTILE_SECRET`, set with `npx wrangler secret put` |
| `indexer/sources.json` | sitemap URL, extra pages to include, pages to exclude, pages in the overview |
| Repo secrets (Actions) | `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN` (Workers AI + Vectorize, Edit) for `indexer.yml` |
| Vectorize index | `portfolio`, 768 dimensions, cosine |
