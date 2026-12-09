import type { ApiMessage, Mode, Source } from './types.ts'

export type ChatResult =
  | { ok: true; reply: string; sources: Source[] }
  | { ok: false; status: number; error: string }

// Same origin as the page (chat.michaelrooney.dev/api/*), so a relative
// URL is all that's needed: no CORS, no hard-coded host.
export async function sendChat(
  messages: ApiMessage[],
  turnstileToken: string,
  mode: Mode,
): Promise<ChatResult> {
  let res: Response
  try {
    res = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages, turnstileToken, mode }),
    })
  } catch {
    return { ok: false, status: 0, error: "Couldn't reach the server. Check your connection." }
  }

  // The Worker always answers JSON: { reply } or { error }.
  let data: { reply?: string; sources?: Source[]; error?: string } = {}
  try {
    data = await res.json()
  } catch {
    // fall through with an empty object
  }

  if (res.ok && data.reply) {
    return { ok: true, reply: data.reply, sources: safeSources(data.sources) }
  }
  return {
    ok: false,
    status: res.status,
    error: data.error ?? `Something went wrong (HTTP ${res.status}).`,
  }
}

// Source links come from the Worker's index, but they still end up as
// clickable hrefs, so only well-formed links to the portfolio site get through.
const SITE = 'https://michaelrooney.dev/'

function safeSources(sources: unknown): Source[] {
  if (!Array.isArray(sources)) return []
  return sources.filter(
    (s): s is Source =>
      typeof s?.n === 'number' &&
      typeof s?.title === 'string' &&
      typeof s?.url === 'string' &&
      s.url.startsWith(SITE),
  )
}
