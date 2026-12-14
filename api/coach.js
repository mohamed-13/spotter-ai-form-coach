// POST /api/coach  { messages: [{ role, content }], history: [...], model? }
// -> { result: { answer, sources: [{ id, title }] }, meta }
// Retrieval-augmented coach: grounded in the exercise knowledge base and the user's own history.

import { route } from "./_lib/http.js";
import { complete } from "./_lib/providers.js";
import { retrieve } from "./_lib/kb.js";

export const config = { maxDuration: 60 };

const SCHEMA = {
  name: "coach_answer",
  schema: {
    type: "object",
    additionalProperties: false,
    required: ["answer", "sources"],
    properties: {
      answer: { type: "string" },
      sources: { type: "array", items: { type: "string" } },
    },
  },
};

const clip = (s, n) => String(s ?? "").slice(0, n);

function historyText(history) {
  const rows = (Array.isArray(history) ? history : []).slice(-15);
  if (!rows.length) return "No sessions recorded yet.";
  return rows
    .map((h) => `- ${clip(h.date, 10)} ${clip(h.exercise, 40)}: score ${Number(h.score) || "?"}/10; issues: ${(Array.isArray(h.issues) ? h.issues : []).map((i) => clip(i, 100)).join("; ") || "none"}`)
    .join("\n");
}

export default route("coach", async (body) => {
  const messages = (Array.isArray(body.messages) ? body.messages : [])
    .filter((m) => (m.role === "user" || m.role === "assistant") && typeof m.content === "string")
    .slice(-8)
    .map((m) => ({ role: m.role, content: clip(m.content, 1500) }));
  const question = [...messages].reverse().find((m) => m.role === "user")?.content;
  if (!question) throw Object.assign(new Error("Ask a question first."), { status: 400 });

  const { chunks, method } = await retrieve(question, 4);
  const system = `You are Spotter's coach: a friendly strength coach for beginners at a college rec center.
Answer using the KNOWLEDGE and the user's HISTORY below. Be specific to their history when it is relevant
(mention their real scores and recurring mistakes). Keep answers short: under 150 words, plain language, use a
short list when giving steps or a plan. If asked for a weekly plan, use only exercises from the knowledge base.
You are not a doctor: for pain or injuries, tell them to stop and see a professional.
If the knowledge doesn't cover the question, say so briefly and give safe general advice.
Return JSON: { "answer": string (markdown allowed), "sources": [ids of the knowledge chunks you used] }.

KNOWLEDGE:
${chunks.map((c) => `[${c.id}] ${c.title}\n${c.text}`).join("\n\n")}

HISTORY (this user's past sessions, newest last):
${historyText(body.history)}`;

  const ids = new Set(chunks.map((c) => c.id));
  const { data, meta } = await complete([{ role: "system", content: system }, ...messages], {
    preferred: body.model,
    schema: SCHEMA,
    maxTokens: 2500,
    validate: (raw) => {
      if (typeof raw?.answer !== "string" || !raw.answer.trim()) throw new Error("missing answer");
      const used = (Array.isArray(raw.sources) ? raw.sources : []).filter((id) => ids.has(id));
      return { answer: raw.answer.trim(), sources: used.map((id) => ({ id, title: chunks.find((c) => c.id === id).title })) };
    },
  });
  return { result: data, meta: { ...meta, retrieval: method, retrieved: chunks.map((c) => ({ id: c.id, score: c.score })) } };
});
