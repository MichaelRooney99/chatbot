import type { Chunk, Doc, Sources } from './types.ts'

/** Fixed ID the Worker looks up directly (never via similarity search). */
export const OVERVIEW_ID = 'overview'

const PER_PAGE_CHARS = 2_200
// Vectorize allows 10 KiB of metadata per vector; leave room for the other fields.
const MAX_CHARS = 8_000

/**
 * One passage summarizing the site, assembled from the pages listed in
 * sources.json `overview`. Chunk-level search can't answer "describe Mike"
 * or "summarize his projects" (no single chunk is *about* that), so the
 * Worker includes this with every portfolio answer instead. Built from the
 * site's own text on every run, so it never drifts from what the site says.
 */
export function buildOverview(sources: Sources, docs: Doc[]): Chunk | null {
  const parts: string[] = []

  for (const { url, sections } of sources.overview) {
    const doc = docs.find((d) => d.url === url)
    if (!doc) {
      console.warn(`  ! overview page not indexed: ${url}`)
      continue
    }
    const body = doc.sections
      .slice(0, sections ?? doc.sections.length)
      .map((s) => (s.heading ? `${s.heading}: ${s.paragraphs.join(' ')}` : s.paragraphs.join(' ')))
      .join('\n')
    parts.push(`From "${doc.title}" (${url}):\n${body.slice(0, PER_PAGE_CHARS)}`)
  }
  if (parts.length === 0) return null

  const text = [
    'Overview of michaelrooney.dev, the portfolio of Mike (Michael) Rooney. The site is written in first person by Mike.',
    ...parts,
  ].join('\n\n').slice(0, MAX_CHARS)

  return {
    id: OVERVIEW_ID,
    url: 'https://michaelrooney.dev/',
    title: 'Overview of michaelrooney.dev',
    heading: '',
    source: 'site',
    text,
    chars: text.length,
    estTokens: Math.ceil(text.length / 4),
  }
}
