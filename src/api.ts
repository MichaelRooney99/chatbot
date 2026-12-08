import type { ApiMessage } from './types.ts'

export type ChatResult =
  | { ok: true; reply: string }
  | { ok: false; status: number; error: string }

// Same origin as the page (chat.michaelrooney.dev/api/*), so a relative
// URL is all that's needed: no CORS, no hard-coded host.
export async function sendChat(
  messages: ApiMessage[],
  turnstileToken: string,
): Promise<ChatResult> {
  let res: Response
  try {
    res = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages, turnstileToken }),
    })
  } catch {
    return { ok: false, status: 0, error: "Couldn't reach the server. Check your connection." }
  }

  // The Worker always answers JSON: { reply } or { error }.
  let data: { reply?: string; error?: string } = {}
  try {
    data = await res.json()
  } catch {
    // fall through with an empty object
  }

  if (res.ok && data.reply) {
    return { ok: true, reply: data.reply }
  }
  return {
    ok: false,
    status: res.status,
    error: data.error ?? `Something went wrong (HTTP ${res.status}).`,
  }
}
