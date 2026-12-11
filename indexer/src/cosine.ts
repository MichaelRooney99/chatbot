// Recompute Vectorize's similarity scores by hand, to see that the search
// is just arithmetic. Embeds a question, asks Vectorize for the closest
// passages *with their stored vectors*, then does the cosine math locally
// and prints it next to the score Vectorize reported.
//
//   npx tsx src/cosine.ts "what is the homelab status page?"
//
// Costs one embedding (a few Neurons). Reads nothing it doesn't print.

import { configFromEnv, embed, type Config } from './cloudflare.ts'

try {
  process.loadEnvFile(new URL('../.env', import.meta.url))
} catch {
  // no .env: variables must already be set
}

// --- The three pieces of math -------------------------------------------

/** Multiply position by position, add it all up. */
function dot(a: number[], b: number[]): number {
  let sum = 0
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i]
  return sum
}

/** Length of the arrow: square root of the vector dotted with itself. */
function length(a: number[]): number {
  return Math.sqrt(dot(a, a))
}

/** Dot product with both lengths divided out: only the angle is left. */
function cosine(a: number[], b: number[]): number {
  return dot(a, b) / (length(a) * length(b))
}

// --- Vectorize query that also returns the stored numbers ----------------

type MatchWithValues = { id: string; score: number; values: number[]; metadata?: Record<string, string> }

async function queryWithValues(cfg: Config, vector: number[], topK: number): Promise<MatchWithValues[]> {
  const res = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${cfg.accountId}/vectorize/v2/indexes/${cfg.index}/query`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${cfg.apiToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ vector, topK, returnValues: true, returnMetadata: 'all' }),
    },
  )
  const body = (await res.json()) as { success: boolean; result: { matches: MatchWithValues[] }; errors?: unknown }
  if (!body.success) throw new Error(`query failed: ${JSON.stringify(body.errors)}`)
  return body.result.matches
}

const f = (n: number, digits = 4) => n.toFixed(digits)

// --- Walkthrough ---------------------------------------------------------

async function main() {
  const question = process.argv.slice(2).join(' ').trim()
  if (!question) throw new Error('Usage: npx tsx src/cosine.ts "your question"')

  // Step 0: the 3-number example, so the real run has something to match.
  const a = [1, 2, 2], b = [2, 1, 2], c = [2, 4, 4]
  console.log('\nStep 0: the small example')
  console.log(`  a·b = ${dot(a, b)}, |a| = ${length(a)}, |b| = ${length(b)}, cosine = ${f(cosine(a, b), 3)}`)
  console.log(`  a·c = ${dot(a, c)}, |c| = ${length(c)}, cosine = ${f(cosine(a, c), 3)}  (same direction, twice as long)`)

  const cfg = configFromEnv()

  // Step 1: the question becomes 768 numbers.
  const [q] = await embed(cfg, [question])
  console.log(`\nStep 1: "${question}" → ${q.length} numbers`)
  console.log(`  first five: ${q.slice(0, 5).map((n) => f(n)).join(', ')}, …`)
  console.log(`  length |q| = ${f(length(q))}`)

  // Step 2: Vectorize returns the closest passages, with their own 768 numbers.
  const matches = await queryWithValues(cfg, q, 3)
  if (matches.length === 0) throw new Error('No matches: is the index empty?')
  const top = matches[0]
  const p = top.values
  const label = (m: MatchWithValues) => (m.metadata?.heading ? `${m.metadata.title} › ${m.metadata.heading}` : m.metadata?.title)
  console.log(`\nStep 2: closest passage: ${label(top)}`)
  console.log(`  first five: ${p.slice(0, 5).map((n) => f(n)).join(', ')}, …`)
  console.log(`  length |p| = ${f(length(p))}`)

  // Step 3: multiply pairwise and add, shown for the first five of 768.
  console.log('\nStep 3: multiply position by position, then add')
  let running = 0
  for (let i = 0; i < 5; i++) {
    const product = q[i] * p[i]
    running += product
    console.log(`  [${i}] ${f(q[i])} × ${f(p[i])} = ${f(product, 6)}   running total ${f(running, 6)}`)
  }
  console.log(`  … 763 more pairs …`)
  console.log(`  q·p = ${f(dot(q, p), 6)}`)

  // Step 4: divide by both lengths.
  const mine = cosine(q, p)
  console.log('\nStep 4: divide by both lengths')
  console.log(`  ${f(dot(q, p), 6)} / (${f(length(q))} × ${f(length(p))}) = ${f(mine, 6)}`)
  console.log(`  Vectorize reported:            ${f(top.score, 6)}`)

  // Step 5: the same check for the rest, plus passage against passage.
  console.log('\nStep 5: every match, by hand vs. Vectorize')
  for (const m of matches) {
    console.log(`  ${f(cosine(q, m.values))}  vs  ${f(m.score)}   ${label(m)}`)
  }
  if (matches.length > 1) {
    console.log(`\n  Passage #1 vs passage #2 (no question involved): ${f(cosine(matches[0].values, matches[1].values))}`)
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err)
  process.exit(1)
})
