// What the Worker accepts: only these two roles. The system prompt is
// added server-side and can't be sent from here.
export type ChatRole = 'user' | 'assistant'

/** General = open-ended chat. Portfolio = answers only from michaelrooney.dev. */
export type Mode = 'general' | 'portfolio'

/** A page a portfolio-mode answer drew on; n matches the [n] in the reply. */
export type Source = { n: number; title: string; url: string }

export type ApiMessage = {
  role: ChatRole
  content: string
}

// What the page renders. 'notice' rows are local status messages
// (errors, rate limits) and are never sent to the API.
export type DisplayMessage = {
  id: number
  role: ChatRole | 'notice'
  content: string
  /** Portfolio mode only: pages cited by this answer. */
  sources?: Source[]
}

// Mirrors the Worker's limits so the UI can stop bad requests before
// they're sent. The Worker still enforces these on its own.
export const MAX_MESSAGE_CHARS = 1000
export const MAX_HISTORY = 10
