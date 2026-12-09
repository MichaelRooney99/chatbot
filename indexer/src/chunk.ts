import { createHash } from 'node:crypto'
import type { Chunk, Doc } from './types.ts'

// ~350 tokens per chunk. bge-base-en-v1.5 reads at most 512 tokens and
// silently ignores the rest, so MAX_CHARS keeps a safety margin.
const TARGET_CHARS = 1400
const MAX_CHARS = 1800
const MIN_CHARS = 200
/** A short last paragraph is repeated at the start of the next chunk. */
const OVERLAP_MAX_CHARS = 400
/** Chunks smaller than this carry too little meaning to be worth a vector. */
const DROP_BELOW_CHARS = 80

/**
 * Split a doc into chunks. Sections never mix: every chunk belongs to
 * exactly one heading, so its "Title › Heading" prefix is accurate.
 */
export function chunkDoc(doc: Doc): Chunk[] {
  const texts: { heading: string; text: string }[] = []

  for (const section of doc.sections) {
    // "Title (May 28, 2026) › Heading": the date lets the model tell an
    // April note from a December one when they disagree.
    const label = doc.date ? `${doc.title} (${doc.date})` : doc.title
    const prefix = section.heading ? `${label} › ${section.heading}` : label
    for (const group of groupParagraphs(section.paragraphs.flatMap(splitLong))) {
      texts.push({ heading: section.heading, text: `${prefix}\n\n${group.join('\n\n')}` })
    }
  }

  const meaningful = texts.filter((t) => t.text.length >= DROP_BELOW_CHARS)
  const kept = meaningful.length > 0 ? meaningful : texts

  return kept.map(({ heading, text }, i) => ({
    id: chunkId(doc.url, i),
    url: doc.url,
    title: doc.title,
    heading,
    source: doc.source,
    text,
    chars: text.length,
    estTokens: Math.ceil(text.length / 4),
  }))
}

/** Stable across rebuilds; 32 hex chars fits Vectorize's 64-byte ID limit. */
export function chunkId(url: string, index: number): string {
  return createHash('sha256').update(`${url}#${index}`).digest('hex').slice(0, 32)
}

const total = (ps: string[]) => ps.reduce((n, p) => n + p.length, 0)

/** Pack paragraphs into ~TARGET_CHARS groups with a little overlap. */
function groupParagraphs(paragraphs: string[]): string[][] {
  const groups: string[][] = []
  let current: string[] = []

  for (const p of paragraphs) {
    if (current.length > 0 && total(current) + p.length > TARGET_CHARS) {
      groups.push(current)
      const last = current[current.length - 1]
      current = current.length > 1 && last.length <= OVERLAP_MAX_CHARS ? [last] : []
    }
    current.push(p)
  }

  // Skip a trailing group that is nothing but the overlap paragraph.
  const prev = groups[groups.length - 1]
  const onlyOverlap = prev && current.length === 1 && current[0] === prev[prev.length - 1]
  if (current.length > 0 && !onlyOverlap) groups.push(current)

  // Fold a tiny final group into the one before it when it fits.
  if (groups.length >= 2) {
    const last = groups[groups.length - 1]
    const before = groups[groups.length - 2]
    const extra = last[0] === before[before.length - 1] ? last.slice(1) : last
    if (total(last) < MIN_CHARS && total(before) + total(extra) <= MAX_CHARS) {
      groups.splice(groups.length - 2, 2, [...before, ...extra])
    }
  }
  return groups
}

/** Break a paragraph that's too long on its own: sentences (or lines for code), then hard cut. */
function splitLong(p: string): string[] {
  if (p.length <= MAX_CHARS) return [p]

  const isCode = p.includes('\n')
  const sep = isCode ? '\n' : ' '
  const pieces = isCode ? p.split('\n') : p.split(/(?<=[.!?])\s+/)

  const out: string[] = []
  let buf = ''
  for (const piece of pieces) {
    if (piece.length > MAX_CHARS) {
      if (buf) out.push(buf)
      buf = ''
      for (let i = 0; i < piece.length; i += TARGET_CHARS) out.push(piece.slice(i, i + TARGET_CHARS))
    } else if (buf && buf.length + piece.length + 1 > TARGET_CHARS) {
      out.push(buf)
      buf = piece
    } else {
      buf = buf ? buf + sep + piece : piece
    }
  }
  if (buf) out.push(buf)
  return out
}
