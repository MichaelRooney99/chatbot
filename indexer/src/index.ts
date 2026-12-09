// Portfolio-mode indexer.
//
//   npm run dry-run                      # every page
//   npm run dry-run -- --limit 10        # first 10 pages (quick check)
//
// Source: michaelrooney.dev only (every page in sitemap.xml, plus
// includeUrls, minus excludeUrls). GitHub READMEs are deliberately not
// indexed: the portfolio site is the curated, recruiter-facing source.
//
// Dry run = fetch + clean + chunk, then write the results to out/ for
// review. Nothing is embedded or uploaded. (Upload is the next step.)

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { chunkDoc } from './chunk.ts'
import { buildOverview, OVERVIEW_ID } from './overview.ts'
import { extractPage, parseSitemap } from './site.ts'
import type { Chunk, Doc, Sources } from './types.ts'

const OUT_DIR = new URL('../out/', import.meta.url)
const USER_AGENT = 'chatbot-indexer (+https://chat.michaelrooney.dev)'
const CONCURRENCY = 4
const RUN_STAMP = Date.now()

const args = process.argv.slice(2)
const limit = Number(argValue('--limit') ?? Infinity)

function argValue(flag: string): string | undefined {
  const i = args.indexOf(flag)
  return i >= 0 ? args[i + 1] : undefined
}

/** GET with a timeout and one retry. Returns null on 404 or repeated failure. */
async function fetchText(url: string, headers: Record<string, string> = {}): Promise<string | null> {
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      // Unique query string per run: right after a deploy, GitHub Pages'
      // CDN can still serve the old copy of a page for a few minutes, and
      // a distinct URL skips that cache. Stored URLs stay clean.
      const fresh = `${url}${url.includes('?') ? '&' : '?'}_=${RUN_STAMP}`
      const res = await fetch(fresh, {
        headers: { 'User-Agent': USER_AGENT, ...headers },
        signal: AbortSignal.timeout(15_000),
      })
      if (res.status === 404) return null
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return await res.text()
    } catch (err) {
      if (attempt === 2) {
        console.warn(`  ! ${url}: ${(err as Error).message}`)
        return null
      }
      await new Promise((r) => setTimeout(r, 1000))
    }
  }
  return null
}

/** Run fn over items, a few at a time. */
async function mapLimit<T, R>(items: T[], fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length)
  let next = 0
  const workers = Array.from({ length: Math.min(CONCURRENCY, items.length) }, async () => {
    while (next < items.length) {
      const i = next++
      results[i] = await fn(items[i])
    }
  })
  await Promise.all(workers)
  return results
}

/** Pages listed (in the sitemap or includeUrls) that couldn't be fetched. */
const failedUrls: string[] = []

async function collectSite(sources: Sources): Promise<Doc[]> {
  const xml = await fetchText(sources.sitemap)
  if (!xml) throw new Error(`Could not fetch sitemap ${sources.sitemap}`)
  const urls = [...new Set([...parseSitemap(xml), ...sources.includeUrls])]
    .filter((u) => !sources.excludeUrls.includes(u))
    .slice(0, limit)
  console.log(`Site: ${urls.length} pages (sitemap + includeUrls, minus excludeUrls)`)

  const docs = await mapLimit(urls, async (url) => {
    const html = await fetchText(url)
    if (!html) failedUrls.push(url)
    return html ? extractPage(url, html) : null
  })
  return docs.filter((d): d is Doc => d !== null)
}

function report(chunks: Chunk[], docs: Doc[]): string {
  // The overview is fetched by ID, never searched, so it gets its own line
  // instead of skewing the per-passage stats (it's ~2,000 tokens).
  const overview = chunks.find((c) => c.id === OVERVIEW_ID)
  const passages = chunks.filter((c) => c.id !== OVERVIEW_ID)
  const sizes = passages.map((c) => c.estTokens).sort((a, b) => a - b)
  const pct = (p: number) => sizes[Math.min(sizes.length - 1, Math.floor(p * sizes.length))] ?? 0
  const perDoc = new Map<string, number>()
  for (const c of passages) perDoc.set(c.url, (perDoc.get(c.url) ?? 0) + 1)
  const empty = docs.filter((d) => !perDoc.has(d.url)).map((d) => d.url)
  const tooBig = passages.filter((c) => c.estTokens > 480)

  const top = [...perDoc.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10)
  return [
    `Pages: ${docs.length}`,
    `Chunks: ${chunks.length} (${passages.length} passages + ${overview ? 1 : 0} overview)`,
    `Est. tokens per passage: min ${sizes[0] ?? 0}, median ${pct(0.5)}, p95 ${pct(0.95)}, max ${sizes[sizes.length - 1] ?? 0}`,
    `Overview: ~${overview?.estTokens ?? 0} tokens (fetched by ID, not searched)`,
     `Stored dimensions: ${chunks.length * 768} (free tier: 5,000,000)`,
    '',
    `Most chunks per doc:`,
    ...top.map(([url, n]) => `  ${String(n).padStart(3)}  ${url}`),
    '',
    `URLs that failed to fetch: broken sitemap entries? (${failedUrls.length}):`,
    ...failedUrls.map((u) => `  ${u}`),
    '',
    `Docs that produced no chunks (${empty.length}):`,
    ...empty.map((u) => `  ${u}`),
    '',
    `Chunks over ~480 tokens, may be truncated by the 512-token embedder (${tooBig.length}):`,
    ...tooBig.map((c) => `  ${c.estTokens}  ${c.url} › ${c.heading}`),
  ].join('\n')
}

/** Human-readable dump: what the search will actually be matching against. */
function preview(chunks: Chunk[]): string {
  return chunks
    .map((c) => `### ${c.url}\n_${c.source} · ~${c.estTokens} tokens · id ${c.id}_\n\n${c.text}\n`)
    .join('\n---\n\n')
}

async function main() {
  const sources = JSON.parse(
    await readFile(new URL('../sources.json', import.meta.url), 'utf8'),
  ) as Sources

  const docs = await collectSite(sources)

  const chunks = docs.flatMap(chunkDoc)
  const overview = buildOverview(sources, docs)
  if (overview) chunks.unshift(overview)
  else console.warn('  ! no overview passage built: check sources.json "overview"')

  // IDs must be unique across the whole index.
  const ids = new Set(chunks.map((c) => c.id))
  if (ids.size !== chunks.length) throw new Error('Duplicate chunk IDs: check for repeated URLs')

  await mkdir(OUT_DIR, { recursive: true })
  const summary = report(chunks, docs)
  await writeFile(new URL('chunks.json', OUT_DIR), JSON.stringify(chunks, null, 2))
  await writeFile(new URL('chunks-preview.md', OUT_DIR), preview(chunks))
  await writeFile(new URL('report.txt', OUT_DIR), summary + '\n')

  console.log('\n' + summary)
  console.log('\nDry run only: nothing embedded or uploaded.')
  console.log('Review out/chunks-preview.md, then adjust sources.json excludes if needed.')
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
