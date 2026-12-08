// chat-api Worker
//
// Routes (via wrangler.toml): chat.michaelrooney.dev/api/*
//   GET  /api/health  -> liveness check
//   POST /api/chat    -> { messages: ChatMessage[] } -> { reply: string }
//
// Same origin as the front end, so no CORS headers are sent at all:
// browsers on other sites can't call this. (curl can. Turnstile and
// rate limiting come next and are the real gate.)

interface Env {
  AI: Ai;
  MODEL: string;
}

type ChatMessage = {
  role: "user" | "assistant";
  content: string;
};

// Limits that protect the free daily allocation. Enforced here, never
// trusted from the client.
const MAX_BODY_BYTES = 20_000;
const MAX_MESSAGE_CHARS = 1_000;
const MAX_HISTORY = 10; // most recent messages sent to the model
const MAX_REPLY_TOKENS = 400;

const SYSTEM_PROMPT =
  "You are a helpful, friendly assistant on a developer's portfolio site. " +
  "Keep answers concise: a few short paragraphs at most. Use plain text.";

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/api/health") {
      return json({ ok: true, from: "worker" });
    }

    if (url.pathname === "/api/chat") {
      if (request.method !== "POST") {
        return json({ error: "Use POST." }, 405);
      }
      return handleChat(request, env);
    }

    return json({ error: "Not found." }, 404);
  },
} satisfies ExportedHandler<Env>;

async function handleChat(request: Request, env: Env): Promise<Response> {
  // 1. Read and size-check the body before parsing it.
  const raw = await request.text();
  if (raw.length > MAX_BODY_BYTES) {
    return json({ error: "Request too large." }, 413);
  }

  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return json({ error: "Body must be JSON." }, 400);
  }

  // 2. Validate the conversation shape.
  const result = validateMessages(body);
  if ("error" in result) {
    return json({ error: result.error }, 400);
  }

  // 3. Keep only the recent history, and put our system prompt first.
  //    The client can't send a "system" role (validation rejects it),
  //    so visitors can't replace the instructions.
  const messages = [
    { role: "system", content: SYSTEM_PROMPT },
    ...result.messages.slice(-MAX_HISTORY),
  ];

  // 4. Call the model.
  try {
    const output = (await env.AI.run(env.MODEL as keyof AiModels, {
      messages,
      max_tokens: MAX_REPLY_TOKENS,
    })) as ModelOutput;

    const reply = extractReply(output);
    if (!reply) {
      return json({ error: "The model returned an empty reply." }, 502);
    }
    return json({ reply });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("AI.run failed:", message);

    // Free-plan daily allocation used up: calls fail instead of billing.
    if (/4006|neuron|allocation/i.test(message)) {
      return json(
        { error: "The demo has used today's free AI allowance. It resets at 6 PM Central." },
        503,
      );
    }
    return json({ error: "The AI service is unavailable right now." }, 502);
  }
}

function validateMessages(
  body: unknown,
): { messages: ChatMessage[] } | { error: string } {
  if (typeof body !== "object" || body === null || !("messages" in body)) {
    return { error: "Expected { messages: [...] }." };
  }

  const list = (body as { messages: unknown }).messages;
  if (!Array.isArray(list) || list.length === 0) {
    return { error: "messages must be a non-empty array." };
  }

  const messages: ChatMessage[] = [];
  for (const item of list) {
    if (typeof item !== "object" || item === null) {
      return { error: "Each message must be an object." };
    }
    const { role, content } = item as { role?: unknown; content?: unknown };

    if (role !== "user" && role !== "assistant") {
      return { error: "role must be 'user' or 'assistant'." };
    }
    if (typeof content !== "string" || content.trim() === "") {
      return { error: "content must be a non-empty string." };
    }
    if (content.length > MAX_MESSAGE_CHARS) {
      return { error: `Messages are limited to ${MAX_MESSAGE_CHARS} characters.` };
    }
    messages.push({ role, content: content.trim() });
  }

  if (messages[messages.length - 1].role !== "user") {
    return { error: "The last message must be from the user." };
  }

  return { messages };
}

// Workers AI models don't all answer in the same shape. Older ones return
// { response: "..." }; newer ones (e.g. Gemma 4) return the OpenAI-style
// { choices: [{ message: { content: "..." } }] }. Accepting both means
// swapping MODEL in wrangler.toml never needs a code change.
type ModelOutput = {
  response?: string;
  choices?: { message?: { content?: string | null } }[];
};

function extractReply(output: ModelOutput): string | undefined {
  const text = output.response ?? output.choices?.[0]?.message?.content;
  return text?.trim() || undefined;
}

function json(data: unknown, status = 200): Response {
  return Response.json(data, { status });
}
