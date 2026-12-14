// Provider-agnostic LLM layer. Every provider speaks the OpenAI chat-completions format,
// so one client handles all of them; only the base URL, key and a few quirks differ.
//
// Keys come from environment variables only (never from the browser):
//   OPENAI_API_KEY (or OPENAI_KEY)       -> OpenAI
//   TAMU_API_KEY   (or TAMU_CHAT_KEY)    -> TAMU AI Chat (OpenAI-compatible, Open WebUI)
// AI_MODEL_CHAIN (optional) overrides the default fallback order, e.g.
//   "tamu:protected.gpt-5.4-mini,openai:gpt-5.4-mini"

const env = (...names) => names.map((n) => (process.env[n] || "").trim()).find(Boolean) || "";

export const PROVIDERS = {
  openai: {
    label: "OpenAI",
    url: "https://api.openai.com/v1/chat/completions",
    embedUrl: "https://api.openai.com/v1/embeddings",
    key: () => env("OPENAI_API_KEY", "OPENAI_KEY"),
  },
  tamu: {
    label: "TAMU AI",
    url: "https://chat-api.tamu.ai/api/chat/completions",
    key: () => env("TAMU_API_KEY", "TAMU_CHAT_KEY"),
    // Open WebUI streams by default; we want one JSON response.
    extra: { stream: false },
  },
};

/**
 * Models offered in the app's model picker. `schema: true` means the model honours
 * OpenAI structured outputs (json_schema); the others get the schema in the prompt and
 * their JSON is validated afterwards. Prices are USD per 1M tokens (input / output),
 * from OpenAI's pricing pages in Dec 2026; TAMU AI is free to students, so 0.
 */
export const MODELS = [
  { id: "tamu:protected.gpt-5.4-mini", label: "GPT-5.4 mini (TAMU AI)", schema: true, price: [0, 0] },
  { id: "tamu:protected.gemini-3.5-flash", label: "Gemini 3.5 Flash (TAMU AI)", schema: false, price: [0, 0] },
  { id: "tamu:protected.Claude-Haiku-4.5", label: "Claude Haiku 4.5 (TAMU AI)", schema: false, price: [0, 0] },
  { id: "openai:gpt-5.4-mini", label: "GPT-5.4 mini (OpenAI)", schema: true, price: [0.75, 4.5] },
  { id: "openai:gpt-4.1-mini", label: "GPT-4.1 mini (OpenAI)", schema: true, price: [0.4, 1.6] },
];

const DEFAULT_CHAIN = ["tamu:protected.gpt-5.4-mini", "openai:gpt-5.4-mini", "openai:gpt-4.1-mini"];

const split = (id) => {
  const i = id.indexOf(":");
  return { provider: id.slice(0, i), model: id.slice(i + 1) };
};

export const modelInfo = (id) => MODELS.find((m) => m.id === id) || { id, label: id, schema: false, price: null };

/** Models whose provider has a key configured. */
export function availableModels() {
  return MODELS.filter((m) => PROVIDERS[split(m.id).provider]?.key());
}

/** The fallback chain: the requested model first (if usable), then the configured default order. */
export function modelChain(preferred) {
  const configured = env("AI_MODEL_CHAIN")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const base = configured.length ? configured : DEFAULT_CHAIN;
  const usable = new Set(availableModels().map((m) => m.id));
  const chain = [preferred, ...base].filter((id, i, arr) => id && arr.indexOf(id) === i && usable.has(id));
  return chain;
}

export function costUsd(id, usage) {
  const price = modelInfo(id).price;
  if (!price || !usage) return null;
  const inTok = usage.prompt_tokens ?? 0;
  const outTok = usage.completion_tokens ?? 0;
  return (inTok * price[0] + outTok * price[1]) / 1e6;
}

const RETRYABLE = /HTTP (408|409|429|5\d\d)|timed out|fetch failed|ECONNRESET|overloaded|unavailable|no answer/i;

/** One chat-completions call. Returns { text, usage, latencyMs }. */
async function callOnce(id, messages, { schema, timeoutMs = 45_000, maxTokens = 1200 } = {}) {
  const { provider, model } = split(id);
  const p = PROVIDERS[provider];
  if (!p) throw new Error(`Unknown provider ${provider}`);
  const info = modelInfo(id);
  const body = {
    model,
    messages,
    max_completion_tokens: maxTokens,
    ...(p.extra || {}),
    ...(schema && info.schema ? { response_format: { type: "json_schema", json_schema: { name: schema.name, strict: true, schema: schema.schema } } } : {}),
  };
  const t0 = Date.now();
  let res;
  try {
    res = await fetch(p.url, {
      method: "POST",
      headers: { Authorization: `Bearer ${p.key()}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    throw new Error(e.name === "TimeoutError" ? `${id} timed out` : `${id}: ${e.message}`);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data?.error?.message || data?.detail || "request failed";
    throw new Error(`${id}: ${String(msg).slice(0, 200)} (HTTP ${res.status})`);
  }
  const choice = data.choices?.[0];
  const text = choice?.message?.content;
  if (!text) throw new Error(`${id} returned no answer (${choice?.finish_reason || "empty"})`);
  // Reasoning models spend part of the token budget thinking; a cut-off answer is useless JSON.
  if (choice.finish_reason === "length") throw new Error(`${id} ran out of tokens before finishing`);
  return { text, usage: data.usage || null, latencyMs: Date.now() - t0 };
}

/** Pulls the JSON object out of a reply that may be wrapped in ```json fences or prose. */
export function parseJson(text) {
  const cleaned = String(text).replace(/^\s*```(?:json)?/i, "").replace(/```\s*$/, "").trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start >= 0 && end > start) return JSON.parse(cleaned.slice(start, end + 1));
    throw new Error("model reply was not valid JSON");
  }
}

/**
 * Runs the chain until one model returns valid output. `validate(json)` must return the
 * cleaned object or throw. Returns { data, meta } where meta records every attempt
 * (for the stats page and server logs).
 */
export async function complete(messages, { preferred, schema, validate = (x) => x, noFallback = false, ...opts } = {}) {
  // noFallback: only the requested model (used by the eval harness so failures aren't masked).
  const chain = noFallback ? modelChain(preferred).filter((id) => id === preferred) : modelChain(preferred);
  if (!chain.length) {
    const err = new Error("No AI provider is configured on the server.");
    err.code = "NO_PROVIDER";
    throw err;
  }
  const attempts = [];
  for (const id of chain) {
    try {
      const r = await callOnce(id, messages, { schema, ...opts });
      let data;
      try {
        data = validate(schema ? parseJson(r.text) : r.text);
      } catch (e) {
        attempts.push({ model: id, ok: false, error: `invalid output: ${e.message} [${String(r.text).slice(0, 120).replace(/\s+/g, " ")}]`, latencyMs: r.latencyMs });
        continue; // a different model may do better
      }
      const meta = {
        model: id,
        label: modelInfo(id).label,
        latencyMs: r.latencyMs,
        inputTokens: r.usage?.prompt_tokens ?? null,
        outputTokens: r.usage?.completion_tokens ?? null,
        costUsd: costUsd(id, r.usage),
        attempts: [...attempts, { model: id, ok: true, latencyMs: r.latencyMs }],
        fallback: attempts.length > 0,
      };
      return { data, meta };
    } catch (e) {
      attempts.push({ model: id, ok: false, error: e.message, retryable: RETRYABLE.test(e.message) });
      // Any failure (overload, timeout, bad key, unsupported model) moves on to the next model.
    }
  }
  const err = new Error(`All models failed: ${attempts.map((a) => a.error).join(" | ")}`);
  err.attempts = attempts;
  throw err;
}

/** Text embeddings (OpenAI first, TAMU fallback). Returns an array of vectors or null. */
export async function embed(texts) {
  const tries = [
    PROVIDERS.openai.key() && { url: PROVIDERS.openai.embedUrl, key: PROVIDERS.openai.key(), model: "text-embedding-3-small" },
    PROVIDERS.tamu.key() && { url: "https://chat-api.tamu.ai/api/embeddings", key: PROVIDERS.tamu.key(), model: "protected.text-embedding-3-small" },
  ].filter(Boolean);
  for (const t of tries) {
    try {
      const res = await fetch(t.url, {
        method: "POST",
        headers: { Authorization: `Bearer ${t.key}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model: t.model, input: texts }),
        signal: AbortSignal.timeout(20_000),
      });
      const data = await res.json();
      const vecs = data?.data?.map((d) => d.embedding);
      if (res.ok && vecs?.length === texts.length) return vecs;
    } catch {
      /* try the next provider */
    }
  }
  return null;
}
