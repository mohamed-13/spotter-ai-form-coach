// POST /api/analyze  { exerciseId, frames: [{ img, t, why }], measurements, model? }
// -> { result, meta }

import { route } from "./_lib/http.js";
import { complete } from "./_lib/providers.js";
import { analysisMessages, analysisSchema, mergeRules, normalizeAnalysis, parseAnalyzeRequest, PROMPT_VERSION, framingGuard } from "./_lib/analysis.js";

export const config = { maxDuration: 60 };

export default route("analyze", async (body) => {
  const { ex, frames, measurements, model } = parseAnalyzeRequest(body);
  const guarded = framingGuard(measurements);
  if (guarded) {
    // Saves a model call and avoids feedback about body parts nobody can see.
    return { result: guarded, meta: { model: "rule:framing-guard", label: "Framing check (no AI call)", latencyMs: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, attempts: [], fallback: false, frames: frames.length, promptVersion: PROMPT_VERSION } };
  }
  const { data, meta } = await complete(analysisMessages(ex, frames, measurements), {
    preferred: model,
    schema: analysisSchema(ex),
    validate: (raw) => normalizeAnalysis(raw, ex),
    maxTokens: 4000, // room for reasoning tokens (Gemini/GPT-5 think before answering)
    noFallback: body.noFallback === true,
  });
  return { result: mergeRules(data, ex, measurements), meta: { ...meta, frames: frames.length, promptVersion: PROMPT_VERSION } };
});
