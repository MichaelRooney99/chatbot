import { useEffect, useRef, useState } from 'react'
import type { FormEvent, KeyboardEvent } from 'react'
import { sendChat } from './api.ts'
import { useTurnstile } from './useTurnstile.ts'
import {
  MAX_HISTORY,
  MAX_MESSAGE_CHARS,
  type ApiMessage,
  type DisplayMessage,
} from './types.ts'

const SITE_KEY = import.meta.env.VITE_TURNSTILE_SITE_KEY as string

const SUGGESTIONS = [
  'Explain DNS like I’m new to networking.',
  'Give me three tips for writing a clear bug report.',
  'What’s the difference between TCP and UDP?',
]

// Screen-reader labels per row type (lookup table, not if/else).
const ROLE_LABEL: Record<DisplayMessage['role'], string> = {
  user: 'You said',
  assistant: 'Assistant said',
  notice: 'Notice',
}

let nextId = 1

export default function App() {
  const [messages, setMessages] = useState<DisplayMessage[]>([])
  const [input, setInput] = useState('')
  const [sending, setSending] = useState(false)
  const turnstile = useTurnstile(SITE_KEY)
  const logRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)

  // Keep the newest message in view. Uses scrollTop rather than
  // scrollIntoView so it behaves the same in tests (jsdom has no
  // scrollIntoView).
  useEffect(() => {
    const log = logRef.current
    if (log) log.scrollTop = log.scrollHeight
  }, [messages, sending])

  const trimmed = input.trim()
  const tooLong = input.length > MAX_MESSAGE_CHARS
  const canSend =
    trimmed !== '' && !tooLong && !sending && turnstile.token !== null

  async function submit(text: string) {
    const content = text.trim()
    if (!content || sending || !turnstile.token) return

    const userMessage: DisplayMessage = { id: nextId++, role: 'user', content }

    // Only real turns go to the API; local notices are display-only.
    const history: ApiMessage[] = [...messages, userMessage]
      .filter((m): m is DisplayMessage & ApiMessage => m.role !== 'notice')
      .map(({ role, content }) => ({ role, content }))
      .slice(-MAX_HISTORY)

    setMessages((prev) => [...prev, userMessage])
    setInput('')
    setSending(true)

    const result = await sendChat(history, turnstile.token)

    // Tokens are single-use: get a fresh one whatever happened.
    turnstile.reset()
    setSending(false)

    if (result.ok) {
      setMessages((prev) => [
        ...prev,
        { id: nextId++, role: 'assistant', content: result.reply },
      ])
    } else {
      // Take the unanswered message back out and return it to the input,
      // so retrying is one click and history never holds a turn with no reply.
      setMessages((prev) => [
        ...prev.filter((m) => m.id !== userMessage.id),
        { id: nextId++, role: 'notice', content: result.error },
      ])
      setInput(content)
    }
    inputRef.current?.focus()
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault()
    if (canSend) void submit(input)
  }

  // Enter sends, Shift+Enter adds a new line.
  function handleKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault()
      if (canSend) void submit(input)
    }
  }

  function clearChat() {
    setMessages([])
    inputRef.current?.focus()
  }

  const verifyStatus = turnstile.failed
    ? 'Verification failed to load. Refresh the page to try again.'
    : turnstile.token === null && !sending
      ? 'Verifying you’re not a bot…'
      : ''

  return (
    <>
      <a href="#message" className="skip-link">
        Skip to message box
      </a>

      <header className="site-header">
        <a href="https://michaelrooney.dev" className="logo" aria-label="Michael Rooney, home">
          MR
        </a>
        <nav aria-label="Primary">
          <a href="https://michaelrooney.dev/portfolio-showcase.html">Work</a>
          <a href="https://michaelrooney.dev/journal.html">Journal</a>
        </nav>
      </header>

      <main id="main" className="chat-page">
        <div className="intro">
          <span className="eyebrow">Project · Cloudflare Workers AI</span>
          <h1>AI Chat</h1>
          <p>
            A general-purpose AI assistant. Conversations aren’t stored
            anywhere: reloading the page clears them.
          </p>
        </div>

        <div
          ref={logRef}
          className="log"
          role="log"
          aria-live="polite"
          aria-label="Conversation"
          aria-busy={sending}
          tabIndex={0}
        >
          {messages.length === 0 && (
            <div className="empty">
              <p>Try one of these, or ask anything:</p>
              <ul>
                {SUGGESTIONS.map((s) => (
                  <li key={s}>
                    <button
                      type="button"
                      className="suggestion"
                      onClick={() => {
                        setInput(s)
                        inputRef.current?.focus()
                      }}
                    >
                      {s}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {messages.map((m) => (
            <div key={m.id} className={`msg msg-${m.role}`}>
              <span className="sr-only">{ROLE_LABEL[m.role]}: </span>
              {/* Model output is untrusted: rendered as text, never HTML. */}
              {m.content}
            </div>
          ))}

          {sending && (
            <div className="msg msg-assistant msg-pending">
              <span className="sr-only">Assistant is typing</span>
              <span aria-hidden="true">Thinking…</span>
            </div>
          )}
        </div>

        <form className="composer" onSubmit={handleSubmit}>
          <label htmlFor="message" className="sr-only">
            Message
          </label>
          <textarea
            id="message"
            ref={inputRef}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Ask anything…"
            rows={2}
            aria-describedby="composer-help"
            aria-invalid={tooLong}
          />
          <div className="composer-row">
            <span id="composer-help" className={tooLong ? 'count over' : 'count'}>
              {input.length}/{MAX_MESSAGE_CHARS}
              <span className="sr-only"> characters. Enter to send, Shift+Enter for a new line.</span>
            </span>
            <div className="composer-actions">
              {messages.length > 0 && (
                <button type="button" className="btn btn-ghost" onClick={clearChat}>
                  Clear
                </button>
              )}
              <button type="submit" className="btn btn-primary" disabled={!canSend}>
                Send
              </button>
            </div>
          </div>
          <div className="verify">
            <div ref={turnstile.containerRef} />
            {verifyStatus && (
              <p className="verify-status" role="status">
                {verifyStatus}
              </p>
            )}
          </div>
        </form>
      </main>

      <footer className="site-footer">
        <span>© 2026 Michael Rooney</span>
        <a href="https://github.com/MichaelRooney99/chatbot">Source on GitHub</a>
        <a href="https://michaelrooney.dev/portfolio-showcase.html">Back to portfolio</a>
      </footer>
    </>
  )
}
