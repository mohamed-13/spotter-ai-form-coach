// Knowledge base for the coach chat (RAG). Built from the same exercise data the app uses,
// plus a few general training notes. Retrieval uses embeddings when a provider supports
// them, and falls back to keyword (BM25-style) scoring otherwise.

import { EXERCISES } from "../../js/exercises.js";
import { embed } from "./providers.js";

const GENERAL = [
  ["warmup", "Warming up", "Warm up for 5 minutes before lifting: light cardio (bike, brisk walk) then a few bodyweight reps of the exercises you plan to do. Warm muscles move better and form is easier to hold."],
  ["pain", "Pain and when to stop", "Stop if you feel sharp pain, joint pain, dizziness or numbness. Normal training feels like muscle effort or burning, not pain in a joint. Spotter is not medical advice; see a doctor or physical therapist about an injury or a health condition."],
  ["progression", "How to progress", "Beginners progress by adding one or two reps per set each week, then adding a set, then adding a little weight. Only progress when form is solid on every rep. Bad form under more weight is how injuries happen."],
  ["frequency", "How often to train", "Beginners do well training the whole body 2-3 times a week with at least one rest day between sessions. Muscles grow during recovery, so sleep and rest days matter."],
  ["breathing", "Breathing and bracing", "Breathe in before the hard part of the rep, brace your core like you're about to be poked in the stomach, and breathe out as you push. Don't hold your breath for long sets."],
  ["tempo", "Rep speed", "Control the lowering phase (about 2-3 seconds) and push up with intent. Slow, controlled reps build better form than fast, bouncy ones."],
  ["camera", "Getting a good recording", "Put the laptop 6-8 ft away at waist height, side view, whole body in frame, bright room, fitted clothes. Pose tracking and AI feedback are only as good as the video."],
  ["sets", "Sets and reps for beginners", "A simple beginner plan is 2-3 sets of 8-12 reps for strength exercises and 2-3 holds of 20-40 seconds for planks and wall sits, resting 60-90 seconds between sets."],
  ["rec", "Training at the Rec", "The Student Rec Center has dumbbells, benches and open floor space for every exercise in Spotter. Fitness staff can help with equipment questions."],
];

function exerciseChunk(ex) {
  const fixes = (ex.pose?.metrics || []).filter((m) => m.target?.fix).map((m) => `${m.target.text}: ${m.target.fix}`);
  return {
    id: `ex:${ex.id}`,
    title: ex.name,
    text: [
      `${ex.name} (${ex.category}, equipment: ${ex.equipment}${ex.hold ? ", timed hold" : ""}). ${ex.blurb}`,
      `Setup: ${ex.setupTips.join(" ")}`,
      `Common mistakes: ${ex.faults.map((f) => f.label).join("; ")}.`,
      fixes.length ? `Measured targets and fixes: ${fixes.join(" ")}` : "",
      ex.sample?.fix ? `Tip: ${ex.sample.fix}` : "",
      `Cues: ${ex.cues.join(", ")}.`,
    ].filter(Boolean).join("\n"),
  };
}

export const CHUNKS = [
  ...EXERCISES.map(exerciseChunk),
  ...GENERAL.map(([id, title, text]) => ({ id: `guide:${id}`, title, text })),
];

// ---- keyword retrieval (fallback) ----------------------------------------

const tokenize = (s) => String(s).toLowerCase().match(/[a-z0-9]+/g)?.filter((w) => w.length > 2) || [];
const docTokens = CHUNKS.map((c) => tokenize(`${c.title} ${c.title} ${c.text}`));
const avgLen = docTokens.reduce((a, t) => a + t.length, 0) / docTokens.length;
const df = {};
for (const toks of docTokens) for (const w of new Set(toks)) df[w] = (df[w] || 0) + 1;

function keywordScores(query) {
  const q = tokenize(query);
  return docTokens.map((toks) => {
    let score = 0;
    for (const w of q) {
      const tf = toks.filter((x) => x === w).length;
      if (!tf) continue;
      const idf = Math.log(1 + (CHUNKS.length - df[w] + 0.5) / (df[w] + 0.5));
      score += idf * ((tf * 2.2) / (tf + 1.2 * (0.25 + 0.75 * (toks.length / avgLen))));
    }
    return score;
  });
}

// ---- embedding retrieval -------------------------------------------------

let chunkVecs = null; // computed once per server instance
let chunkVecsTried = false;

const cosine = (a, b) => {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return dot / (Math.sqrt(na) * Math.sqrt(nb) || 1);
};

/** Top-k chunks for a query. Returns { chunks, method }. */
export async function retrieve(query, k = 4) {
  if (!chunkVecsTried) {
    chunkVecsTried = true;
    chunkVecs = await embed(CHUNKS.map((c) => `${c.title}\n${c.text}`));
  }
  let scores;
  let method = "keyword";
  if (chunkVecs) {
    const [qv] = (await embed([query])) || [];
    if (qv) {
      // Blend in a little keyword signal so exact exercise names always rank.
      const kw = keywordScores(query);
      const maxKw = Math.max(...kw, 1);
      scores = chunkVecs.map((v, i) => cosine(qv, v) + 0.15 * (kw[i] / maxKw));
      method = "embeddings";
    }
  }
  scores ||= keywordScores(query);
  const ranked = scores.map((s, i) => [s, i]).sort((a, b) => b[0] - a[0]).slice(0, k);
  return { chunks: ranked.map(([score, i]) => ({ ...CHUNKS[i], score: Math.round(score * 1000) / 1000 })), method };
}
