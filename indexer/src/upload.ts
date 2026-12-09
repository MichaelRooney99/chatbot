// Upload the reviewed chunks to Vectorize.
//
//   npm run upload                 # embed + upsert out/chunks.json, then delete stale vectors
//   npm run upload -- --no-delete  # embed + upsert only
//
// Reads out/chunks.json exactly as the dry run wrote it, so what gets
// uploaded is what was reviewed. Run `npm run dry-run` first.

import { readFile } from 'node:fs/promises'
import { configFromEnv, deleteIds, embed, listIds, upsert, type VectorRecord } from './cloudflare.ts'
import { OVERVIEW_ID } from './overview.ts'
import type { Chunk } from './types.ts'

const EMBED_BATCH = 50 // texts per embedding call
const UPSERT_BATCH = 500 // vectors per upsert call (Cloudflare allows up to 5,000)
const DELETE_BATCH = 100
/**
 * Refuse to delete when this run has far fewer chunks than the index holds.
 * A sitemap that failed to load or a broken page parser would otherwise
 * wipe most of the index. Override with --force.
 */
const MIN_KEEP_RATIO = 0.6

const args = process.argv.slice(2)

try {
  process.loadEnvFile(new URL('../.env', import.meta.url))
} catch {
  // no .env: fine in CI, where the variables come from Actions secrets
}

async function main() {
  const cfg = configFromEnv()
  const chunks = JSON.parse(
    await readFile(new URL('../out/chunks.json', import.meta.url), 'utf8'),
  ) as Chunk[]
  if (chunks.length === 0) throw new Error('out/chunks.json is empty: run `npm run dry-run` first')
  console.log(`Uploading ${chunks.length} chunks to Vectorize index "${cfg.index}"`)

  // 1. Embed. Metadata carries everything the Worker needs to cite a
  //    source, including the text itself (well under the 10 KiB limit).
  const records: VectorRecord[] = []
  for (let i = 0; i < chunks.length; i += EMBED_BATCH) {
    const batch = chunks.slice(i, i + EMBED_BATCH)
    // The overview passage is fetched by ID, never by similarity, so its
    // vector doesn't matter; embed a prefix to stay inside the model's
    // 512-token input limit.
    const vectors = await embed(cfg, batch.map((c) => (c.id === OVERVIEW_ID ? c.text.slice(0, 1500) : c.text)))
    batch.forEach((c, j) =>
      records.push({
        id: c.id,
        values: vectors[j],
        metadata: { url: c.url, title: c.title, heading: c.heading, text: c.text },
      }),
    )
    process.stdout.write(`\r  embedded ${records.length}/${chunks.length}`)
  }
  console.log()

  // 2. Upsert. Same ID = replace, so re-runs update chunks in place.
  for (let i = 0; i < records.length; i += UPSERT_BATCH) {
    const id = await upsert(cfg, records.slice(i, i + UPSERT_BATCH))
    console.log(`  upserted ${Math.min(i + UPSERT_BATCH, records.length)}/${records.length} (mutation ${id})`)
  }

  // 3. Delete vectors this run didn't produce (pages removed or re-chunked).
  if (args.includes('--no-delete')) {
    console.log('Skipping stale-vector cleanup (--no-delete).')
  } else {
    const current = new Set(chunks.map((c) => c.id))
    const existing = await listIds(cfg)
    const stale = existing.filter((id) => !current.has(id))

    if (existing.length > 0 && current.size < existing.length * MIN_KEEP_RATIO && !args.includes('--force')) {
      throw new Error(
        `This run has ${current.size} chunks but the index holds ${existing.length}. ` +
          `Refusing to delete ${stale.length} vectors in case the crawl broke. ` +
          `Check out/report.txt, then re-run with --force if the drop is intended.`,
      )
    }
    for (let i = 0; i < stale.length; i += DELETE_BATCH) {
      await deleteIds(cfg, stale.slice(i, i + DELETE_BATCH))
    }
    console.log(`Removed ${stale.length} stale vectors (index listed ${existing.length}).`)
  }

  console.log(
    '\nDone. Vectorize applies changes asynchronously: allow a minute, then check with\n' +
      `  npx wrangler vectorize info ${cfg.index}\n` +
      '  npm run query -- "what is the homelab status page?"',
  )
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err)
  process.exit(1)
})
