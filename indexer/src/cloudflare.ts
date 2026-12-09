// Minimal Cloudflare REST client for the two services the indexer uses:
// Workers AI (embeddings) and Vectorize (store / list / delete / query).
// Endpoint paths and body formats match what `wrangler vectorize` itself
// sends (checked against wrangler 4.x source).

const API = 'https://api.cloudflare.com/client/v4'
export const EMBED_MODEL = '@cf/baai/bge-base-en-v1.5'
export const DIMENSIONS = 768

export type Config = { accountId: string; apiToken: string; index: string }

/** Reads credentials from the environment (or indexer/.env, loaded by the caller). */
export function configFromEnv(): Config {
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID
  const apiToken = process.env.CLOUDFLARE_API_TOKEN
  if (!accountId || !apiToken) {
    throw new Error(
      'Set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN (in indexer/.env locally, or as GitHub Actions secrets).',
    )
  }
  return { accountId, apiToken, index: process.env.VECTORIZE_INDEX ?? 'portfolio' }
}

type Envelope<T> = { success: boolean; result: T; errors?: { code: number; message: string }[] }

/** Call the API, unwrap { success, result }, retry once on 429/5xx. */
async function call<T>(cfg: Config, path: string, init: RequestInit = {}): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(`${API}/accounts/${cfg.accountId}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${cfg.apiToken}`, ...init.headers },
      signal: AbortSignal.timeout(60_000),
    })
    const body = (await res.json().catch(() => null)) as Envelope<T> | null

    if (res.ok && body?.success) return body.result

    const detail = body?.errors?.map((e) => `${e.code}: ${e.message}`).join('; ') || `HTTP ${res.status}`
    if (attempt < 3 && (res.status === 429 || res.status >= 500)) {
      await new Promise((r) => setTimeout(r, 2000 * attempt))
      continue
    }
    throw new Error(`${init.method ?? 'GET'} ${path} failed: ${detail}`)
  }
}

/**
 * Embed texts with cls pooling. Queries must use the same model and pooling
 * as indexing, or the vectors aren't comparable.
 */
export async function embed(cfg: Config, texts: string[]): Promise<number[][]> {
  const result = await call<{ shape: number[]; data: number[][] }>(cfg, `/ai/run/${EMBED_MODEL}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: texts, pooling: 'cls' }),
  })
  if (result.data.length !== texts.length || result.data.some((v) => v.length !== DIMENSIONS)) {
    throw new Error(`Unexpected embedding shape ${JSON.stringify(result.shape)}`)
  }
  return result.data
}

export type VectorRecord = {
  id: string
  values: number[]
  metadata: Record<string, string>
}

/** Upsert as NDJSON (same multipart format wrangler uses). Async on Cloudflare's side. */
export async function upsert(cfg: Config, records: VectorRecord[]): Promise<string> {
  const form = new FormData()
  const ndjson = records.map((r) => JSON.stringify(r)).join('\n')
  form.append('vectors', new Blob([ndjson], { type: 'application/x-ndjson' }), 'vectors.ndjson')
  const result = await call<{ mutationId: string }>(cfg, `/vectorize/v2/indexes/${cfg.index}/upsert`, {
    method: 'POST',
    body: form,
  })
  return result.mutationId
}

/** Every vector ID currently in the index (paged, 1,000 at a time). */
export async function listIds(cfg: Config): Promise<string[]> {
  const ids: string[] = []
  let cursor: string | undefined
  do {
    const qs = new URLSearchParams({ count: '1000', ...(cursor ? { cursor } : {}) })
    const page = await call<{ vectors: { id: string }[]; isTruncated: boolean; nextCursor?: string }>(
      cfg,
      `/vectorize/v2/indexes/${cfg.index}/list?${qs}`,
    )
    ids.push(...page.vectors.map((v) => v.id))
    cursor = page.isTruncated ? page.nextCursor : undefined
  } while (cursor)
  return ids
}

export async function deleteIds(cfg: Config, ids: string[]): Promise<void> {
  await call(cfg, `/vectorize/v2/indexes/${cfg.index}/delete_by_ids`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ids }),
  })
}

export type Match = { id: string; score: number; metadata?: Record<string, string> }

export async function query(cfg: Config, vector: number[], topK: number): Promise<Match[]> {
  const result = await call<{ matches: Match[] }>(cfg, `/vectorize/v2/indexes/${cfg.index}/query`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ vector, topK, returnMetadata: 'all' }),
  })
  return result.matches
}
