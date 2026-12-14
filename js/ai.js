// Client side of the AI: talks to our own /api routes (which hold the keys), never to a provider.
// If the server has no AI configured (or the user picks "Sample feedback"), the app runs in
// demo mode with canned feedback so it still works end to end.

import { selectKeyFrames } from "./keyframes.js";
import * as store from "./store.js";

const MODEL_KEY = "spotter:model";
export const SAMPLE_MODEL = "sample";

let health = null;

export async function init() {
  if (health) return health;
  try {
    const res = await fetch("api/health", { cache: "no-store" });
    health = res.ok ? await res.json() : { aiEnabled: false, models: [] };
  } catch {
    health = { aiEnabled: false, models: [] };
  }
  return health;
}

export const models = () => health?.models || [];

/** The model the user picked, or the server default. "sample" = demo feedback. */
export function currentModel() {
  const saved = localStorage.getItem(MODEL_KEY);
  if (saved === SAMPLE_MODEL) return SAMPLE_MODEL;
  if (saved && models().some((m) => m.id === saved)) return saved;
  return health?.defaultModel || SAMPLE_MODEL;
}

export function setModel(id) {
  localStorage.setItem(MODEL_KEY, id);
}

/** True when real AI feedback will be used. */
export function keyReady() {
  return !!health?.aiEnabled && currentModel() !== SAMPLE_MODEL;
}

export function modelLabel(id) {
  return id === SAMPLE_MODEL ? "Sample feedback (no AI)" : models().find((m) => m.id === id)?.label || id;
}

async function post(path, body) {
  const res = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Server error (HTTP ${res.status})`);
  return data;
}

// ---- form analysis ------------------------------------------------------

/**
 * frames: snapshots from the clip [{ t (s), img, values }]. Picks the most informative
 * key frames, sends them with the MediaPipe measurements, returns the normalized result.
 */
export async function analyzeClip(ex, measurements, frames) {
  const keyFrames = selectKeyFrames(frames, measurements, ex);
  if (!keyReady()) {
    await new Promise((r) => setTimeout(r, 1000));
    return { ...sampleAnalysis(ex), keyFrames };
  }
  if (!keyFrames.length) throw new Error("No frames were captured from this clip. Re-record and try again.");
  const { result, meta } = await post("api/analyze", {
    exerciseId: ex.id,
    model: currentModel(),
    measurements,
    frames: keyFrames.map(({ img, label, why }) => ({ img, t: label, why })),
  });
  store.logCall({ route: "analyze", exerciseId: ex.id, ...meta });
  return { ...result, mode: "ai", meta, keyFrames };
}

const SAMPLES = {
  squat: {
    score: 6, repsObserved: 7,
    good: ["Chest stayed up through every rep", "Smooth, controlled pace"],
    issues: [
      { tag: "knee_cave", problem: "Knees caving inward on the way up", fix: "Push your knees out over your pinky toes as you stand.", timestamp: "0:05" },
      { tag: "shallow_depth", problem: "Not reaching parallel depth", fix: "Sit a little lower until your thighs are parallel to the floor.", timestamp: "0:09" },
    ],
    cues: ["Knees out", "Sit deeper", "Chest up"],
  },
  pushup: {
    score: 6, repsObserved: 8,
    good: ["Full lockout at the top of each rep"],
    issues: [
      { tag: "hip_sag", problem: "Hips sagging toward the floor", fix: "Squeeze your glutes and brace your core to keep one straight line.", timestamp: "0:06" },
      { tag: "elbow_flare", problem: "Elbows flaring out wide", fix: "Tuck your elbows to about 45 degrees from your body.", timestamp: "0:10" },
    ],
    cues: ["Straight line", "Elbows 45°", "Brace core"],
  },
  lunge: {
    score: 7, repsObserved: 6,
    good: ["Torso stayed tall", "Good step length"],
    issues: [
      { tag: "knee_cave", problem: "Front knee drifting inward", fix: "Keep your front knee stacked over your ankle and in line with your toes.", timestamp: "0:07" },
    ],
    cues: ["Knee over ankle", "Tall torso"],
  },
  plank: {
    score: 7, repsObserved: null,
    good: ["Elbows directly under shoulders", "Neck stayed neutral"],
    issues: [
      { tag: "hip_sag", problem: "Hips starting to sag near the end", fix: "Squeeze your glutes and pull your belly button toward your spine.", timestamp: "0:11" },
    ],
    cues: ["Hips level", "Squeeze glutes"],
  },
};

export function sampleAnalysis(ex) {
  const fromExercise = ex.sample && {
    score: 6,
    repsObserved: ex.hold ? null : 6,
    good: [ex.sample.good || "Controlled pace through the set"],
    issues: [{ tag: "other", problem: ex.sample.problem, fix: ex.sample.fix, timestamp: "0:07" }],
    cues: ex.cues,
  };
  const generic = { score: 7, repsObserved: ex.hold ? null : 6, good: ["Controlled pace through the set"], issues: [], cues: ex.cues };
  const s = SAMPLES[ex.id] || fromExercise || generic;
  return {
    visible: true,
    exerciseMatches: true,
    visibilityIssue: null,
    ...s,
    issues: s.issues.map((i) => ({ severity: "form", source: "ai", ...i })),
    mode: "sample",
    meta: null,
  };
}

// ---- per-exercise history summary --------------------------------------

/** Local, no-AI summary used in demo mode or if the API call fails. */
export function localSummary(history) {
  if (!history.length) return { focusNextTime: "", recurring: [], fixed: [], trend: "steady" };
  const latest = history[history.length - 1];
  const label = (i) => (i.tag && i.tag !== "other" ? i.tag : i.problem.trim().toLowerCase());
  const counts = {};
  const names = {};
  for (const h of history) {
    for (const i of h.issues || []) {
      counts[label(i)] = (counts[label(i)] || 0) + 1;
      names[label(i)] = i.problem;
    }
  }
  const latestSet = new Set((latest.issues || []).map(label));
  const recurring = [...latestSet].filter((p) => counts[p] >= 2).map((p) => names[p]);
  const fixed = Object.keys(counts).filter((p) => !latestSet.has(p)).map((p) => names[p]);
  const diff = latest.score - history[0].score;
  const trend = history.length < 2 ? "steady" : diff > 0 ? "improving" : diff < 0 ? "declining" : "steady";
  const top = latest.issues?.[0];
  const focusNextTime = top ? `${top.fix}` : "Great form last time. Keep the same focus and add a rep or two.";
  return { focusNextTime, recurring, fixed, trend };
}

export async function summarizeHistory(ex, history) {
  if (!keyReady() || !history.length) return localSummary(history);
  try {
    const { result, meta } = await post("api/summary", {
      exerciseId: ex.id,
      model: currentModel(),
      history: history.map((h) => ({ date: h.date, score: h.score, issues: (h.issues || []).map((i) => ({ problem: i.problem, tag: i.tag })) })),
    });
    store.logCall({ route: "summary", exerciseId: ex.id, ...meta });
    return result;
  } catch {
    return localSummary(history);
  }
}

// ---- coach chat (RAG) ---------------------------------------------------

/** messages: [{ role, content }]; history: compact past sessions for grounding. */
export async function askCoach(messages, history) {
  if (!keyReady()) {
    return {
      answer: "The AI coach needs a live AI model. Pick a model on the stats page, or run Spotter with an API key configured.",
      sources: [],
    };
  }
  const { result, meta } = await post("api/coach", { model: currentModel(), messages: messages.slice(-8), history });
  store.logCall({ route: "coach", ...meta });
  return result;
}
