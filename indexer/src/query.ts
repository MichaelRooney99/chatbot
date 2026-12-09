// Ask the index a question and see what retrieval returns: the same
// embed + query the Worker will do, without the model. Use it to
// spot-check the upload and to pick the score threshold.
//
//   npm run query -- "what is the homelab status page?"
//   npm run query -- "what's Mike's salary?" --top 10

import { configFromEnv, embed, query } from './cloudflare.ts'

try {
  process.loadEnvFile(new URL('../.env', import.meta.url))
} catch {
  // no .env: variables must already be set
}

const args = process.argv.slice(2)
const topFlag = args.indexOf('--top')
const top = topFlag >= 0 ? Number(args[topFlag + 1]) : 6
// Drop "--top N" only when it's present. (Without the guard, indexOf
// returns -1 and "topFlag + 1" silently removed the first argument,
// which is the whole question when the shell passes it as one string.)
const question = (topFlag >= 0 ? args.filter((_, i) => i !== topFlag && i !== topFlag + 1) : args)
  .join(' ')
  .trim()

async function main() {
  if (!question) throw new Error('Usage: npm run query -- "your question"')
  const cfg = configFromEnv()
  const [vector] = await embed(cfg, [question])
  const matches = await query(cfg, vector, top)

  console.log(`\n"${question}"  (top ${top})\n`)
  for (const m of matches) {
    const md = m.metadata ?? {}
    const where = md.heading ? `${md.title} › ${md.heading}` : md.title
    const body = (md.text ?? '').split('\n\n').slice(1).join(' ').slice(0, 160)
    console.log(`${m.score.toFixed(3)}  ${where}`)
    console.log(`       ${md.url}`)
    console.log(`       ${body}…\n`)
  }
  if (matches.length === 0) console.log('No matches: is the index empty, or still processing the upload?')
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err)
  process.exit(1)
})
