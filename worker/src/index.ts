// chat-api Worker
//
// Routes (via wrangler.toml): chat.michaelrooney.dev/api/*
//   GET  /api/health  -> liveness check
//   POST /api/chat    -> { messages: ChatMessage[], turnstileToken: string,
//                          mode?: "general" | "portfolio" }
//                     -> { reply: string, sources?: Source[] }
//
// General mode: open-ended chat. Portfolio mode: answers only from
// michaelrooney.dev via retrieval (see portfolio.ts).
//
// Same origin as the front end, so no CORS headers are sent at all:
// browsers on other sites can't call this. curl can, which is why every
// chat request also needs a per-IP rate-limit pass and a valid Turnstile
// token. Order is cheapest check first:
//   size -> rate limit -> JSON/shape -> Turnstile (network call)
//   -> [portfolio: retrieval] -> model

import { NOT_COVERED, buildPrompt, citedSources, offTopic, retrieve, type Source } from "./portfolio";

interface Env {
  AI: Ai;
  MODEL: string;
  CHAT_LIMITER: RateLimit;
  TURNSTILE_SECRET: string;
  VECTORIZE: Vectorize;
}


type ChatMessage = {
  role: "user" | "assistant";
  content: string;
};

// Limits that protect the free daily allocation. Enforced here, never
// trusted from the client.
const MAX_BODY_BYTES = 20_000;
const MAX_MESSAGE_CHARS = 1_000; // what a visitor can type
// Earlier assistant replies come back from the browser as history. They're
// the bot's own words, often longer than 1,000 chars, so rejecting them
// broke every request after a long answer. They're shortened instead: still
// bounded, since the browser could send anything in that slot.
const MAX_HISTORY_REPLY_CHARS = 2_000;
const MAX_HISTORY = 10; // most recent messages sent to the model
// Budget for everything the model generates, including any hidden
// reasoning it does before answering. 400 was too small for Gemma 4:
// broader questions spent it all on reasoning and returned no answer.
const MAX_REPLY_TOKENS = 1_500;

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

  // 2. Per-IP rate limit. CF-Connecting-IP is set by Cloudflare's edge,
  //    so the client can't forge it.
  const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
  const { success: underLimit } = await env.CHAT_LIMITER.limit({ key: ip });
  if (!underLimit) {
    return json({ error: "Too many messages. Wait a minute and try again." }, 429);
  }

  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return json({ error: "Body must be JSON." }, 400);
  }

  // 3. Validate the conversation shape and mode.
  const result = validateMessages(body);
  if ("error" in result) {
    return json({ error: result.error }, 400);
  }
  const mode = (body as { mode?: unknown }).mode ?? "general";
  if (mode !== "general" && mode !== "portfolio") {
    return json({ error: "mode must be 'general' or 'portfolio'." }, 400);
  }

  // 4. Turnstile: proves a real browser on our page made this request.
  //    Tokens are single-use and expire after 5 minutes, so the front
  //    end gets a fresh one for every message.
  const token = (body as { turnstileToken?: unknown }).turnstileToken;
  if (typeof token !== "string" || token === "") {
    return json({ error: "Missing verification token." }, 403);
  }
  if (!(await verifyTurnstile(token, ip, env.TURNSTILE_SECRET))) {
    return json({ error: "Verification failed. Refresh the page and try again." }, 403);
  }

  // 5. Build the model input. The client can't send a "system" role
  //    (validation rejects it), so visitors can't replace the instructions.
  if (mode === "portfolio") {
    let prompt;
    try {
      const retrieval = await retrieve(env, result.messages);
      // Clearly unrelated to the site: fixed reply, no model call. Doesn't
      // depend on a small model admitting it doesn't know, and costs nothing.
      if (offTopic(retrieval)) return json({ reply: NOT_COVERED, sources: [] });
      prompt = await buildPrompt(env, retrieval.kept, result.messages);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error("Retrieval failed:", message);
      // Searching embeds the question, which uses the same daily allowance
      // as chat, so running out shows up here first in portfolio mode.
      if (isQuotaError(message)) return json({ error: QUOTA_MESSAGE }, 503);
      return json({ error: "Search is unavailable right now. Try General mode." }, 502);
    }
    return answer(env, prompt.messages, prompt.sources);
  }

  return answer(env, [
    { role: "system", content: SYSTEM_PROMPT },
    ...result.messages.slice(-MAX_HISTORY),
  ]);
}

/** 6. Call the model; shared by both modes. */
async function answer(
  env: Env,
  messages: { role: string; content: string }[],
  sources?: Source[],
): Promise<Response> {
  try {
    const output = (await env.AI.run(env.MODEL as keyof AiModels, {
      messages,
      max_tokens: MAX_REPLY_TOKENS,
      // Ask the chat template to skip the thinking phase. A chat demo
      // doesn't need it, and it's what was eating the token budget.
      // Templates ignore keys they don't use, so this is safe on any model.
      chat_template_kwargs: { enable_thinking: false },
    } as AiTextGenerationInput)) as ModelOutput;

    const reply = cleanReply(extractReply(output));
    if (!reply) {
      // Log enough to tell *why* from `wrangler tail`: finish_reason
      // "length" plus reasoning text means the budget went to thinking.
      const choice = output.choices?.[0];
      const thinking =
        choice?.message?.reasoning_content ?? choice?.message?.reasoning ?? "";
      console.warn("Empty reply:", JSON.stringify({
        finish_reason: choice?.finish_reason,
        usage: output.usage,
        reasoning_chars: thinking.length,
      }));
      return json({ error: "The model didn't produce an answer. Try asking again, or more briefly." }, 502);
    }
    return json(sources ? { reply, sources: citedSources(reply, sources) } : { reply });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("AI.run failed:", message);

    // Free-plan daily allocation used up: calls fail instead of billing.
    if (isQuotaError(message)) return json({ error: QUOTA_MESSAGE }, 503);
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
    if (role === "user" && content.length > MAX_MESSAGE_CHARS) {
      return { error: `Messages are limited to ${MAX_MESSAGE_CHARS} characters.` };
    }
    const text = content.trim();
    messages.push({
      role,
      content: role === "assistant" ? text.slice(0, MAX_HISTORY_REPLY_CHARS) : text,
    });
  }

  if (messages[messages.length - 1].role !== "user") {
    return { error: "The last message must be from the user." };
  }

  return { messages };
}

const ALLOWED_HOSTNAME = "chat.michaelrooney.dev";

async function verifyTurnstile(
  token: string,
  ip: string,
  secret: string,
): Promise<boolean> {
  const form = new FormData();
  form.append("secret", secret);
  form.append("response", token);
  form.append("remoteip", ip);

  try {
    const res = await fetch(
      "https://challenges.cloudflare.com/turnstile/v0/siteverify",
      { method: "POST", body: form },
    );
    const outcome = (await res.json()) as {
      success: boolean;
      hostname?: string;
      "error-codes"?: string[];
    };

    if (!outcome.success) {
      console.warn("Turnstile rejected:", outcome["error-codes"]);
      return false;
    }
    // A token solved on some other site using our site key doesn't count.
    if (outcome.hostname !== ALLOWED_HOSTNAME) {
      console.warn("Turnstile hostname mismatch:", outcome.hostname);
      return false;
    }
    return true;
  } catch (err) {
    console.error("Turnstile verify failed:", err);
    return false; // fail closed
  }
}

// Workers AI models don't all answer in the same shape. Older ones return
// { response: "..." }; newer ones (e.g. Gemma 4) return the OpenAI-style
// { choices: [{ message: { content: "..." } }] }. Accepting both means
// swapping MODEL in wrangler.toml never needs a code change.
type ModelOutput = {
  response?: string;
  choices?: {
    finish_reason?: string;
    message?: {
      content?: string | null;
      reasoning_content?: string | null;
      reasoning?: string | null;
    };
  }[];
  usage?: unknown;
};

function extractReply(output: ModelOutput): string | undefined {
  const text = output.response ?? output.choices?.[0]?.message?.content;
  return text?.trim() || undefined;
}

/**
 * The page renders replies as plain text, so markdown the model adds anyway
 * would show up as literal asterisks. Strip emphasis and headings, and turn
 * "* item" bullets into "- item".
 */
function cleanReply(text: string | undefined): string | undefined {
  if (!text) return text;
  return text
    .replace(/(\*\*|__)(.+?)\1/g, "$2")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^(\s*)[*•]\s+/gm, "$1- ")
    .trim() || undefined;
}

const QUOTA_MESSAGE =
  "The demo has used today's free AI allowance. It resets at 6 PM Central.";

/** Workers AI's "daily free allocation used up" error (code 4006). */
function isQuotaError(message: string): boolean {
  return /4006|neuron|allocation/i.test(message);
}

function json(data: unknown, status = 200): Response {
  return Response.json(data, { status });
}
