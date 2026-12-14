// Shared request handling: method check, per-IP rate limit, JSON errors, structured logs.

const WINDOW_MS = 60 * 60 * 1000;
const LIMIT = Number(process.env.RATE_LIMIT_PER_HOUR || 40);
const hits = new Map(); // ip -> [timestamps]. Per server instance: a best-effort guard, not a quota system.

function clientIp(req) {
  const fwd = req.headers["x-forwarded-for"];
  return (Array.isArray(fwd) ? fwd[0] : fwd || "").split(",")[0].trim() || req.socket?.remoteAddress || "unknown";
}

function rateLimited(ip) {
  const now = Date.now();
  const list = (hits.get(ip) || []).filter((t) => now - t < WINDOW_MS);
  list.push(now);
  hits.set(ip, list);
  if (hits.size > 5000) hits.clear();
  return list.length > LIMIT;
}

/** One JSON log line per request; shows up in Vercel's function logs. */
export function log(event) {
  console.log(JSON.stringify({ at: new Date().toISOString(), ...event }));
}

/** Wraps a handler: POST only, rate limit, error -> JSON. `fn(body, req)` returns the response object. */
export function route(name, fn, { limit = true } = {}) {
  return async function handler(req, res) {
    if (req.method !== "POST") return res.status(405).json({ error: "Use POST." });
    if (limit && rateLimited(clientIp(req))) {
      log({ route: name, status: 429 });
      return res.status(429).json({ error: `Rate limit reached (${LIMIT} AI requests per hour). Try again later.` });
    }
    const t0 = Date.now();
    try {
      let body = req.body;
      if (typeof body === "string") body = JSON.parse(body || "{}");
      const out = await fn(body || {}, req);
      log({ route: name, status: 200, ms: Date.now() - t0, model: out?.meta?.model, fallback: out?.meta?.fallback, inTok: out?.meta?.inputTokens, outTok: out?.meta?.outputTokens, cost: out?.meta?.costUsd });
      return res.status(200).json(out);
    } catch (e) {
      const status = e.status || (e.code === "NO_PROVIDER" ? 503 : 502);
      log({ route: name, status, ms: Date.now() - t0, error: e.message, attempts: e.attempts });
      return res.status(status).json({ error: e.message, code: e.code || null });
    }
  };
}
