// What the Worker accepts: only these two roles. The system prompt is
// added server-side and can't be sent from here.
export type ChatRole = 'user' | 'assistant'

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
}

// Mirrors the Worker's limits so the UI can stop bad requests before
// they're sent. The Worker still enforces these on its own.
export const MAX_MESSAGE_CHARS = 1000
export const MAX_HISTORY = 10
