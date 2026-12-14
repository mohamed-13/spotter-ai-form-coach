// Unit tests for the parts that don't need a browser or an API key.
// Run: npm test

import { test } from "node:test";
import assert from "node:assert/strict";

import { EXERCISES, getExercise } from "../js/exercises.js";
import { selectKeyFrames, MAX_KEY_FRAMES } from "../js/keyframes.js";
import { analysisSchema, mergeRules, normalizeAnalysis, parseAnalyzeRequest, analysisPrompt, framingGuard } from "../api/_lib/analysis.js";
import { parseJson, modelChain, costUsd } from "../api/_lib/providers.js";
import { CHUNKS } from "../api/_lib/kb.js";

const img = "data:image/jpeg;base64,AAAA";

test("every exercise has fault tags, and every rule points at a real tag", () => {
  for (const ex of EXERCISES) {
    assert.ok(ex.faults.length >= 4, ex.id);
    for (const m of ex.pose?.metrics || []) {
      if (!m.target) continue;
      assert.ok(m.target.tag, `${ex.id}.${m.key} has no rule`);
      assert.ok(ex.faults.some((f) => f.tag === m.target.tag), `${ex.id}: ${m.target.tag}`);
      assert.ok(m.target.fix && m.target.say, `${ex.id}.${m.key} needs fix + say`);
    }
  }
});

test("schema restricts issue tags to the exercise's faults plus 'other'", () => {
  const ex = getExercise("squat");
  const tags = analysisSchema(ex).schema.properties.issues.items.properties.tag.enum;
  assert.deepEqual(tags, [...ex.faults.map((f) => f.tag), "other"]);
});

test("normalizeAnalysis clamps score, drops unknown tags, caps lists", () => {
  const ex = getExercise("pushup");
  const out = normalizeAnalysis(
    {
      visible: true,
      score: 14,
      repsObserved: "7",
      good: ["a", "b", "c"],
      issues: [
        { tag: "hip_sag", problem: "Hips sag", fix: "Brace", severity: "form" },
        { tag: "made_up", problem: "Something", fix: "x", severity: "weird" },
        { tag: "hip_pike", problem: "", fix: "x" },
        { tag: "head_drop", problem: "Head", fix: "x" },
        { tag: "partial_rom", problem: "Shallow", fix: "x" },
      ],
      cues: ["1", "2", "3", "4"],
    },
    ex
  );
  assert.equal(out.score, 10);
  assert.equal(out.repsObserved, 7);
  assert.equal(out.good.length, 2);
  assert.equal(out.issues.length, 3);
  assert.equal(out.issues[1].tag, "other");
  assert.equal(out.issues[1].severity, "form");
  assert.equal(out.cues.length, 3);
  assert.throws(() => normalizeAnalysis("nope", ex));
});

test("holds never report reps", () => {
  const out = normalizeAnalysis({ score: 7, repsObserved: 3, issues: [] }, getExercise("plank"));
  assert.equal(out.repsObserved, null);
});

test("mergeRules adds a missed measured fault and confirms a matching AI one", () => {
  const ex = getExercise("squat");
  const measurements = { metrics: [{ key: "knee", label: "Knee angle", min: 118, max: 175, avg: 150, met: false }] };
  const base = normalizeAnalysis({ visible: true, score: 8, issues: [] }, ex);
  const added = mergeRules(base, ex, measurements);
  assert.equal(added.issues.length, 1);
  assert.equal(added.issues[0].tag, "shallow_depth");
  assert.equal(added.issues[0].source, "measured");
  assert.match(added.issues[0].problem, /118°/);

  const withAi = normalizeAnalysis({ visible: true, score: 6, issues: [{ tag: "shallow_depth", problem: "Too high", fix: "Sit lower" }] }, ex);
  const confirmed = mergeRules(withAi, ex, measurements);
  assert.equal(confirmed.issues.length, 1);
  assert.equal(confirmed.issues[0].source, "ai+measured");
});

test("mergeRules adds nothing when the body wasn't visible", () => {
  const ex = getExercise("squat");
  const r = mergeRules(normalizeAnalysis({ visible: false, score: 1 }, ex), ex, { metrics: [{ key: "knee", met: false, min: 150 }] });
  assert.equal(r.issues.length, 0);
});

test("parseAnalyzeRequest rejects bad input", () => {
  assert.throws(() => parseAnalyzeRequest({ exerciseId: "nope", frames: [{ img }] }), /Unknown exercise/);
  assert.throws(() => parseAnalyzeRequest({ exerciseId: "squat", frames: [] }), /No frames/);
  assert.throws(() => parseAnalyzeRequest({ exerciseId: "squat", frames: [{ img: "https://evil.example/x.png" }] }), /image data URLs/);
  const ok = parseAnalyzeRequest({ exerciseId: "squat", frames: Array.from({ length: 20 }, () => ({ img, t: "0:01" })) });
  assert.equal(ok.frames.length, 8);
});

test("prompt lists the fault tags and the frame reasons", () => {
  const ex = getExercise("rdl");
  const p = analysisPrompt(ex, null, [{ t: "0:03", why: "rep extreme" }]);
  assert.match(p, /no_hip_hinge/);
  assert.match(p, /0:03 \(rep extreme\)/);
});

test("selectKeyFrames picks rep bottoms and missed targets, spaced apart and in order", () => {
  const ex = getExercise("squat");
  // 15 s at 2 fps, knee angle swinging between 170° and ~110° every 3 s.
  const frames = Array.from({ length: 30 }, (_, i) => {
    const t = i / 2;
    return { t, img, values: { knee: Math.round(140 + 30 * Math.cos((2 * Math.PI * t) / 3)), hip: 120 } };
  });
  const measurements = { metrics: [{ key: "knee", label: "Knee angle", min: 110, max: 170, avg: 140, met: false, target: { stat: "min", op: "<=", value: 100, text: "≤ 100°" } }] };
  const kf = selectKeyFrames(frames, measurements, ex);
  assert.ok(kf.length <= MAX_KEY_FRAMES && kf.length >= 4);
  assert.ok(kf.some((f) => /rep extreme/.test(f.why)));
  for (let i = 1; i < kf.length; i++) {
    assert.ok(kf[i].t > kf[i - 1].t, "sorted by time");
    assert.ok(kf[i].t - kf[i - 1].t >= 0.9, "spaced apart");
  }
  assert.match(kf[0].label, /^\d:\d\d$/);
});

test("selectKeyFrames still works with no pose data", () => {
  const frames = Array.from({ length: 10 }, (_, i) => ({ t: i, img }));
  const kf = selectKeyFrames(frames, null, getExercise("plank"));
  assert.equal(kf.length, MAX_KEY_FRAMES);
  assert.deepEqual(selectKeyFrames([], null, getExercise("plank")), []);
});

test("parseJson handles fenced and chatty replies", () => {
  assert.deepEqual(parseJson('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(parseJson('Sure! Here you go: {"a":2} Hope that helps'), { a: 2 });
  assert.throws(() => parseJson("no json here"));
});

test("model chain only includes providers with keys, preferred first", () => {
  const saved = { ...process.env };
  process.env.OPENAI_API_KEY = "x";
  delete process.env.OPENAI_KEY;
  delete process.env.TAMU_API_KEY;
  delete process.env.TAMU_CHAT_KEY;
  delete process.env.AI_MODEL_CHAIN;
  try {
    const chain = modelChain("openai:gpt-4.1-mini");
    assert.equal(chain[0], "openai:gpt-4.1-mini");
    assert.ok(chain.every((id) => id.startsWith("openai:")));
    assert.ok(!modelChain("tamu:protected.gpt-5.4-mini").includes("tamu:protected.gpt-5.4-mini"));
  } finally {
    process.env = saved;
  }
});

test("cost is computed from token usage", () => {
  assert.equal(costUsd("openai:gpt-5.4-mini", { prompt_tokens: 1_000_000, completion_tokens: 0 }), 0.75);
  assert.equal(costUsd("tamu:protected.gpt-5.4-mini", { prompt_tokens: 5000, completion_tokens: 100 }), 0);
});

test("knowledge base has a chunk per exercise plus guides", () => {
  assert.equal(CHUNKS.filter((c) => c.id.startsWith("ex:")).length, EXERCISES.length);
  assert.ok(CHUNKS.some((c) => c.id === "guide:pain"));
});

test("framing guard blocks clips where the body was barely tracked", () => {
  assert.equal(framingGuard(null), null);
  assert.equal(framingGuard({ detectedPct: 80 }), null);
  const r = framingGuard({ detectedPct: 10 });
  assert.equal(r.visible, false);
  assert.match(r.visibilityIssue, /10%/);
  assert.match(framingGuard({ detectedPct: 0 }).visibilityIssue, /couldn't find/);
});
