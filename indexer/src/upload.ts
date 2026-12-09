// Upload the reviewed chunks to Vectorize, embedding only what changed.
//
//   npm run upload                 # incremental: embed new/changed chunks, delete removed ones
//   npm run upload -- --full       # re-embed everything (after changing chunking or the model)
//   npm run upload -- --no-delete  # skip removing stale vectors
//   npm run upload -- --force      # allow a large drop in chunk count (see MIN_KEEP_RATIO)
//
// Reads out/chunks.json exactly as the dry run wrote it, so what gets
// uploaded is what was reviewed. Run `npm run dry-run` first.
//
// Why incremental: a full rebuild embeds ~1,100 chunks, about 2,500-3,000
// Neurons (measured on the Workers AI dashboard, 2026-12-08), or roughly a
// quarter of the free daily allowance that chat also uses. A new
// journal entry changes ~10 chunks. .state/manifest.json remembers a hash
// of every chunk uploaded last time; only chunks whose hash changed, or
// that the index doesn't actually hold, get embedded again.

import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import {
  configFromEnv,
  deleteIds,
  embed,
  EMBED_MODEL,
  listIds,
  upsert,
  type VectorRecord,
} from './cloudflare.ts'
import { OVERVIEW_ID } from './overview.ts'
import type { Chunk } from './types.ts'

const EMBED_BATCH = 50 // texts per embedding call
const UPSERT_BATCH = 500 // vectors per upsert call (Cloudflare allows up to 5,000)
const DELETE_BATCH = 100
/**
 * Refuse to run when this crawl has far fewer chunks than the index holds.
 * A sitemap that failed to load, or a deploy caught halfway, would
 * otherwise wipe most of the index. Override with --force.
 */
const MIN_KEEP_RATIO = 0.6

const STATE_DIR = new URL('../.state/', import.meta.url)
const MANIFEST = new URL('manifest.json', STATE_DIR)
/** Bump when anything that changes vectors changes (model, pooling, input prep). */
const EMBED_SIGNATURE = `${EMBED_MODEL}|cls|v1`

type Manifest = { signature: string; hashes: Record<string, string> }

const args = process.argv.slice(2)

try {
  process.loadEnvFile(new URL('../.env', import.meta.url))
} catch {
  // no .env: fine in CI, where the variables come from Actions secrets
}

/** Everything that ends up in the vector or its metadata. */
function chunkHash(c: Chunk): string {
  return createHash('sha256')
    .update(JSON.stringify([c.url, c.title, c.heading, c.text]))
    .digest('hex')
    .slice(0, 16)
}

async function loadManifest(): Promise<Manifest | null> {
  try {
    const m = JSON.parse(await readFile(MANIFEST, 'utf8')) as Manifest
    if (m.signature !== EMBED_SIGNATURE) {
      console.log('Manifest is from a different embedding setup: re-embedding everything.')
      return null
    }
    return m
  } catch {
    return null
  }
}

async function main() {
  const cfg = configFromEnv()
  const chunks = JSON.parse(
    await readFile(new URL('../out/chunks.json', import.meta.url), 'utf8'),
  ) as Chunk[]
  if (chunks.length === 0) throw new Error('out/chunks.json is empty: run `npm run dry-run` first')

  // 1. Compare against what the index actually holds, before changing anything.
  const existing = new Set(await listIds(cfg))
  if (existing.size > 0 && chunks.length < existing.size * MIN_KEEP_RATIO && !args.includes('--force')) {
    throw new Error(
      `This run has ${chunks.length} chunks but the index holds ${existing.size}. ` +
        `Refusing to change the index in case the crawl broke (site down, deploy in progress). ` +
        `Check out/report.txt, then re-run with --force if the drop is intended.`,
    )
  }

  const full = args.includes('--full')
  const manifest = full ? null : await loadManifest()
  const hashes = Object.fromEntries(chunks.map((c) => [c.id, chunkHash(c)]))
  const changed = chunks.filter(
    (c) => !manifest || manifest.hashes[c.id] !== hashes[c.id] || !existing.has(c.id),
  )
  console.log(
    `${chunks.length} chunks; index holds ${existing.size}; ` +
      `${changed.length} to embed${manifest ? '' : ' (no usable manifest: full upload)'}`,
  )

  // 2. Embed the changed chunks. Metadata carries everything the Worker
  //    needs to cite a source, including the text (well under 10 KiB).
  const records: VectorRecord[] = []
  for (let i = 0; i < changed.length; i += EMBED_BATCH) {
    const batch = changed.slice(i, i + EMBED_BATCH)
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
    process.stdout.write(`\r  embedded ${records.length}/${changed.length}`)
  }
  if (changed.length > 0) console.log()

  // 3. Upsert. Same ID = replace, so changed chunks update in place.
  for (let i = 0; i < records.length; i += UPSERT_BATCH) {
    const id = await upsert(cfg, records.slice(i, i + UPSERT_BATCH))
    console.log(`  upserted ${Math.min(i + UPSERT_BATCH, records.length)}/${records.length} (mutation ${id})`)
  }

  // 4. Delete vectors this crawl didn't produce (pages removed or re-chunked).
  if (args.includes('--no-delete')) {
    console.log('Skipping stale-vector cleanup (--no-delete).')
  } else {
    const stale = [...existing].filter((id) => !(id in hashes))
    for (let i = 0; i < stale.length; i += DELETE_BATCH) {
      await deleteIds(cfg, stale.slice(i, i + DELETE_BATCH))
    }
    console.log(`Removed ${stale.length} stale vectors.`)
  }

  // 5. Only after everything succeeded: remember what's in the index now.
  await mkdir(STATE_DIR, { recursive: true })
  await writeFile(MANIFEST, JSON.stringify({ signature: EMBED_SIGNATURE, hashes } satisfies Manifest))

  const summary = `Embedded ${records.length}, kept ${chunks.length - records.length} unchanged.`
  console.log(`\n${summary}`)
  // In GitHub Actions, also show it on the run's summary page.
  if (process.env.GITHUB_STEP_SUMMARY) {
    await writeFile(process.env.GITHUB_STEP_SUMMARY, `### Index upload\n\n${summary}\n`, { flag: 'a' })
  }
}
 
main().catch((err) => {
  console.error(err instanceof Error ? err.message : err)
  process.exit(1)
})
