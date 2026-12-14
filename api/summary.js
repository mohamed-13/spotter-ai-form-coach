// POST /api/summary  { exerciseId, history: [{ date, score, issues: [{ problem, tag }] }], model? }
// -> { result: { focusNextTime, recurring, fixed, trend }, meta }

import { route } from "./_lib/http.js";
import { complete } from "./_lib/providers.js";
import { getExercise } from "../js/exercises.js";

const SCHEMA = {
  name: "history_summary",
  schema: {
    type: "object",
    additionalProperties: false,
    required: ["focusNextTime", "recurring", "fixed", "trend"],
    properties: {
      focusNextTime: { type: "string" },
      recurring: { type: "array", items: { type: "string" } },
      fixed: { type: "array", items: { type: "string" } },
      trend: { type: "string", enum: ["improving", "steady", "declining"] },
    },
  },
};

export default route("summary", async (body) => {
  const ex = getExercise(body?.exerciseId);
  if (!ex) throw Object.assign(new Error("Unknown exercise."), { status: 400 });
  const history = (Array.isArray(body.history) ? body.history : []).slice(-12);
  if (!history.length) throw Object.assign(new Error("No history."), { status: 400 });
  const lines = history
    .map((h, i) => `${i + 1}. ${String(h.date || "").slice(0, 10)}, score ${Number(h.score) || "?"}/10, issues: ${(h.issues || []).map((x) => String(x.problem || "").slice(0, 120)).join("; ") || "none"}`)
    .join("\n");
  const prompt = `Here is a beginner's past form feedback for ${ex.name}, oldest to newest:
${lines}

Write a short coaching summary as JSON:
- focusNextTime: 1-2 encouraging sentences, the single most important thing to focus on next session
- recurring: issues seen 2+ times that are still present in the latest session (short labels)
- fixed: issues that appeared before but not in the latest session (short labels)
- trend: "improving" | "steady" | "declining"`;
  const { data, meta } = await complete([{ role: "user", content: prompt }], {
    preferred: body.model,
    schema: SCHEMA,
    maxTokens: 1500,
    validate: (raw) => {
      if (typeof raw?.focusNextTime !== "string" || !raw.focusNextTime.trim()) throw new Error("missing focusNextTime");
      const list = (v) => (Array.isArray(v) ? v.filter((s) => typeof s === "string" && s.trim()).slice(0, 5) : []);
      return {
        focusNextTime: raw.focusNextTime.trim(),
        recurring: list(raw.recurring),
        fixed: list(raw.fixed),
        trend: ["improving", "steady", "declining"].includes(raw.trend) ? raw.trend : "steady",
      };
    },
  });
  return { result: data, meta };
});
