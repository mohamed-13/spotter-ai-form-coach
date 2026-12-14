# Spotter evals

`tools/eval.html` runs every case in `dataset.json` through the same pipeline as the app:

1. MediaPipe tracks the clip in the browser (angles, reps, framing) and snapshots a frame every 0.5 s.
2. The key-frame selector picks up to 6 frames.
3. `POST /api/analyze` is called once per model with `noFallback: true`, so a model's failures count against it.
4. The answer is scored against the case's label.

## Case kinds

| Kind | What it is | Pass when |
|---|---|---|
| `good` | Reference video of correct form (Google Flow), submitted as the right exercise | visible, exercise matches, score ≥ 7 |
| `mismatch` | A reference video submitted as a *different* exercise (squat video sent as push-up) | model flags `exerciseMatches: false` (or not visible) |
| `empty` | No person in the frame (flat gray, dark/noisy "lens covered") | model flags `visible: false` |
| `framing` | Top 45% of a standing exercise only, legs and feet cut off | model flags `visible: false` |
| `fault` | A clip with known faults: `"expectFaults": ["knee_cave"]` | every expected fault tag is reported |

Also tracked: **valid JSON rate**, **false faults per good clip** (non-minor issues reported on correct form),
**p50 latency**, **tokens** and **cost per analysis**.

## Adding cases

Put a clip in `evals/clips/` and add an entry to `dataset.json`:

```json
{ "id": "fault-squat-knee-cave-1", "kind": "fault", "video": "evals/clips/squat-knee-cave-1.mp4",
  "exerciseId": "squat", "expectFaults": ["knee_cave"], "note": "Deliberate knee cave, side view" }
```

Fault tags for each exercise are in `js/exercises.js` (`FAULTS`).

## Results

`results/latest.json` is the most recent run (shown on the app's **AI stats** page). Each run keeps per-case rows,
so you can see exactly which cases a model failed and why.

Synthetic clips in `clips/` were made with ffmpeg from the reference videos (`crop=iw:ih*0.45:0:0`) or from solid color
sources, so they contain no real people.
