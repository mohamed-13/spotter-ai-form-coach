// Form analysis: prompt, JSON schema, output validation, and the rule + LLM merge.
// The prompt is built on the server from the exercise id, so the public endpoint can't be
// used as a general-purpose LLM proxy.

import { getExercise } from "../../js/exercises.js";

export const MAX_FRAMES = 8;
export const PROMPT_VERSION = "v2"; // v1 = original prompt; v2 = observe-first + no-guessing rule + framing guard
export const MIN_TRACKED_PCT = 25;
const MAX_FRAME_CHARS = 400_000; // ~300 KB JPEG as base64

/** JSON schema for structured outputs. `tag` is restricted to the exercise's fault list. */
export function analysisSchema(ex) {
  const tags = [...ex.faults.map((f) => f.tag), "other"];
  return {
    name: "form_analysis",
    schema: {
      type: "object",
      additionalProperties: false,
      required: ["observedExercise", "visible", "exerciseMatches", "visibilityIssue", "score", "repsObserved", "good", "issues", "cues"],
      properties: {
        observedExercise: { type: "string" },
        visible: { type: "boolean" },
        exerciseMatches: { type: "boolean" },
        visibilityIssue: { type: ["string", "null"] },
        score: { type: "integer" },
        repsObserved: { type: ["integer", "null"] },
        good: { type: "array", items: { type: "string" } },
        issues: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["tag", "problem", "fix", "timestamp", "severity"],
            properties: {
              tag: { type: "string", enum: tags },
              problem: { type: "string" },
              fix: { type: "string" },
              timestamp: { type: ["string", "null"] },
              severity: { type: "string", enum: ["safety", "form", "minor"] },
            },
          },
        },
        cues: { type: "array", items: { type: "string" } },
      },
    },
  };
}

function describeMeasurements(m) {
  if (!m) return "No pose measurements available.";
  const lines = [`- Full body tracked in ${m.detectedPct}% of frames.`];
  if (m.reps != null) {
    const per = m.repExtremes?.length ? ` (${String(m.repMetric || "").toLowerCase()} at each rep's deepest point: ${m.repExtremes.map((v) => `${v}°`).join(", ")})` : "";
    lines.push(`- Reps counted: ${m.reps}${per}.`);
  }
  for (const x of m.metrics || []) {
    lines.push(`- ${x.label}: lowest ${x.min}°, highest ${x.max}°, average ${x.avg}°.` + (x.target ? ` Reference: ${x.target.text}. ${x.met ? "MET" : "NOT MET"}.` : ""));
  }
  return lines.join("\n");
}

export function analysisPrompt(ex, measurements, frames) {
  const faultList = ex.faults.map((f) => `  - ${f.tag}: ${f.label}`).join("\n");
  const frameList = frames.map((f, i) => `  ${i + 1}. at ${f.t} (${f.why})`).join("\n");
  return `You are a certified strength and conditioning coach reviewing a BEGINNER at a college recreation center doing: ${ex.name}${ex.hold ? " (a timed hold)" : ""}.

You get ${frames.length} still frames picked from a 15-second webcam clip, in time order. A skeleton and joint-angle labels from MediaPipe pose tracking are drawn on top:
${frameList}

Objective measurements from MediaPipe over the whole clip (2D side-view estimates, about ±10°):
${describeMeasurements(measurements)}

Faults to look for (use these tags; "other" only for a clear problem not on this list):
${faultList}

Step 1 (do this before judging form): look at the body position across the frames and write in "observedExercise"
what the person is actually doing, in a few words (e.g. "standing squat", "push-up on the floor", "lying glute bridge", "no person").
Set "exerciseMatches": false if that is not ${ex.name} or a close variation of it. Body position matters: standing vs lying
vs on hands, upright vs horizontal. If it doesn't match, don't score the form (score 1, no issues).

Rules:
- Only report what you can see in the frames or what the measurements show. Never invent problems.
- If a reference is NOT MET, treat that fault as confirmed and include it.
- Set "visible": false if the body is mostly out of frame, too dark, or no person is present, and say in "visibilityIssue" what to change (e.g. "Move back so your feet are in frame").
- Never guess about body parts you can't see. If the joints a fault depends on (hips, knees, feet, elbows) are cut off, set "visible": false instead of reporting faults.
- At most 3 issues, most important first. "severity": "safety" for injury risk, "form" for technique, "minor" for polish.
- If form is good, return 0-1 minor issues and a high score (8-10). Score 1-10.
- Use plain, encouraging language. Each "fix" is one short, actionable sentence.
- "timestamp" is the m:ss of the frame where you saw it (from the list above), or null.
- "repsObserved": ${ex.hold ? "null (this is a hold)" : "prefer the MediaPipe rep count if given"}.
- "good": 1-2 short strings. "cues": 2-3 phrases of at most 4 words.

Return ONLY a JSON object with keys: observedExercise, visible, exerciseMatches, visibilityIssue, score, repsObserved, good, issues (each: tag, problem, fix, timestamp, severity), cues.`;
}

const str = (v) => (typeof v === "string" ? v.trim() : "");
const arr = (v) => (Array.isArray(v) ? v : []);

/** Validates and cleans model output. Throws if it is unusable (so the next model is tried). */
export function normalizeAnalysis(raw, ex) {
  if (!raw || typeof raw !== "object") throw new Error("not an object");
  if (raw.score == null && raw.visible !== false) throw new Error("missing score");
  const tags = new Set(ex.faults.map((f) => f.tag));
  let score = Math.round(Number(raw.score));
  if (!Number.isFinite(score)) score = 5;
  const reps = raw.repsObserved == null || !Number.isFinite(Number(raw.repsObserved)) ? null : Math.round(Number(raw.repsObserved));
  return {
    observedExercise: str(raw.observedExercise).slice(0, 80) || null,
    visible: raw.visible !== false,
    exerciseMatches: raw.exerciseMatches !== false,
    visibilityIssue: str(raw.visibilityIssue) || null,
    score: Math.min(10, Math.max(1, score)),
    repsObserved: ex.hold ? null : reps,
    good: arr(raw.good).map(str).filter(Boolean).slice(0, 2),
    issues: arr(raw.issues)
      .map((i) => ({
        tag: tags.has(i?.tag) ? i.tag : "other",
        problem: str(i?.problem),
        fix: str(i?.fix),
        timestamp: str(i?.timestamp) || null,
        severity: ["safety", "form", "minor"].includes(i?.severity) ? i.severity : "form",
      }))
      .filter((i) => i.problem)
      .slice(0, 3),
    cues: arr(raw.cues).map(str).filter(Boolean).slice(0, 3),
  };
}

/**
 * Hybrid step: a measured target that was NOT met is a confirmed fault. If the model
 * missed it, add it (marked source "measured"), so the deterministic check always wins.
 */
export function mergeRules(result, ex, measurements) {
  const out = { ...result, issues: result.issues.map((i) => ({ ...i, source: "ai" })) };
  if (!result.visible || !measurements?.metrics) return out;
  for (const m of measurements.metrics) {
    const spec = ex.pose?.metrics.find((s) => s.key === m.key);
    const rule = spec?.target;
    if (m.met !== false || !rule?.tag) continue;
    const hit = out.issues.find((i) => i.tag === rule.tag);
    if (hit) {
      hit.source = "ai+measured";
      continue;
    }
    const label = ex.faults.find((f) => f.tag === rule.tag)?.label || rule.text;
    out.issues.push({ tag: rule.tag, problem: `${label} (measured ${m[rule.stat]}°; target ${rule.text})`, fix: rule.fix, timestamp: null, severity: "form", source: "measured" });
  }
  out.issues = out.issues.slice(0, 4);
  return out;
}

/**
 * Deterministic guard: if MediaPipe saw the full body in under MIN_TRACKED_PCT of frames,
 * don't ask the model at all (in the baseline eval, models invented faults for legs they
 * couldn't see). Returns a ready "not visible" result, or null to continue.
 */
export function framingGuard(measurements) {
  if (!measurements || typeof measurements.detectedPct !== "number" || measurements.detectedPct >= MIN_TRACKED_PCT) return null;
  return {
    observedExercise: null,
    visible: false,
    exerciseMatches: true,
    visibilityIssue:
      measurements.detectedPct === 0
        ? "Spotter couldn't find a full body in the clip. Step back so you're visible from head to feet, in a bright spot."
        : `Your full body was only in frame ${measurements.detectedPct}% of the time. Move back so your head and feet both stay in view.`,
    score: 1,
    repsObserved: null,
    good: [],
    issues: [],
    cues: [],
  };
}

/** Checks the request body. Returns { ex, frames, measurements, model } or throws a 400-style error. */
export function parseAnalyzeRequest(body) {
  const bad = (msg) => Object.assign(new Error(msg), { status: 400 });
  const ex = getExercise(body?.exerciseId);
  if (!ex) throw bad("Unknown exercise.");
  const frames = arr(body.frames).slice(0, MAX_FRAMES);
  if (!frames.length) throw bad("No frames were sent.");
  for (const f of frames) {
    if (typeof f?.img !== "string" || !/^data:image\/(jpeg|png|webp);base64,/.test(f.img)) throw bad("Frames must be image data URLs.");
    if (f.img.length > MAX_FRAME_CHARS) throw bad("A frame is too large.");
  }
  const cleanFrames = frames.map((f) => ({ img: f.img, t: str(f.t).slice(0, 8) || "?", why: str(f.why).slice(0, 80) || "sample" }));
  const measurements = body.measurements && typeof body.measurements === "object" ? body.measurements : null;
  return { ex, frames: cleanFrames, measurements, model: typeof body.model === "string" ? body.model : null };
}

export function analysisMessages(ex, frames, measurements) {
  return [
    {
      role: "user",
      content: [
        { type: "text", text: analysisPrompt(ex, measurements, frames) },
        ...frames.map((f) => ({ type: "image_url", image_url: { url: f.img, detail: "low" } })),
      ],
    },
  ];
}
