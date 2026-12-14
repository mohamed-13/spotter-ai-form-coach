# Spotter: an AI form coach that runs in your browser

Spotter watches you train through your laptop webcam and tells you what to fix, like a spotter at the gym.
Pick an exercise, record a 15-second set (or upload one from your phone), and you get a form score, what you did well,
the top things to fix with the exact moment they happened, spoken cues *while* you train, and a coach you can chat with
about your own progress.

**Live demo:** _coming soon (Vercel)_ · Try the **Alex** demo account to see history, charts and coach notes.

> Built originally by a Texas A&M team at a Google workshop (see [Credits](#credits)), then rebuilt as v2:
> a secure backend, a provider-agnostic AI layer, a hybrid rules + LLM pipeline, live voice coaching, an eval harness,
> observability, and a RAG coach.

## How it works

```mermaid
flowchart LR
  subgraph Browser["Browser (nothing leaves except a few stills)"]
    CAM[Webcam / uploaded clip] --> MP[MediaPipe Pose<br/>33 landmarks per frame]
    MP --> ANG[Joint angles,<br/>rep counter, framing check]
    ANG --> VOICE[Live voice coach<br/>'Go deeper', rep counts]
    ANG --> KF[Key-frame selector<br/>rep bottoms + missed targets]
  end
  KF -- "6 JPEG stills + measurements" --> API
  subgraph Server["Vercel serverless (/api)"]
    API[/api/analyze/] --> PROMPT[Prompt + JSON schema<br/>built server-side]
    PROMPT --> CHAIN{Model chain<br/>with fallback}
    CHAIN --> TAMU[TAMU AI<br/>GPT-5.4 mini · Gemini · Claude]
    CHAIN --> OAI[OpenAI<br/>GPT-5.4 mini · GPT-4.1 mini]
    CHAIN --> VAL[Validate output] --> MERGE[Merge with rule checks<br/>measured faults always win]
  end
  MERGE --> UI[Feedback: score, fixes,<br/>timestamps, frames the AI saw]
```

1. **Pose tracking on device.** [MediaPipe Pose Landmarker](https://ai.google.dev/edge/mediapipe/solutions/vision/pose_landmarker) runs in the browser,
   measures joint angles each frame, counts reps, and checks that your whole body is in frame.
2. **Key frames, not video.** Instead of uploading a clip, Spotter picks the ~6 most useful stills: the bottom of each rep,
   the worst frame for every missed target, and evenly spaced fill frames ([`js/keyframes.js`](js/keyframes.js)). This keeps it fast
   (~2-4 s), cheap (~1.8k tokens), private, and makes it work with any vision model, not just ones that accept video.
3. **Hybrid rules + LLM.** Every exercise has measured targets ("lowest knee angle ≤ 100°"). A target that's clearly missed is a
   *confirmed* fault: if the model doesn't mention it, the server adds it ([`api/_lib/analysis.js`](api/_lib/analysis.js)). Issues show where they came from:
   `📐 measured`, `✓ AI + measured`, or AI only.
4. **Structured outputs with a closed fault list.** The model must tag each issue with one of that exercise's fault tags
   (`knee_cave`, `hip_sag`, ...). This keeps feedback on topic and makes evals exact.
5. **Provider-agnostic with fallback.** One OpenAI-compatible client talks to OpenAI and TAMU AI (Open WebUI). If a model is overloaded,
   times out, or returns invalid JSON, the next one in the chain answers ([`api/_lib/providers.js`](api/_lib/providers.js)).
6. **Keys stay on the server.** The browser only talks to `/api/*`. Prompts are built on the server from the exercise id, so the
   endpoint can't be abused as a free general-purpose LLM proxy, and there's a per-IP rate limit.

## Features

| | |
|---|---|
| 🎥 **Record or upload** | 15 s webcam set with countdown, or upload a clip from your phone |
| 📐 **Live skeleton + angles** | Real-time overlay, full-body framing check, rep counter |
| 🔊 **Live voice coach** | Spoken rep counts and cues during the set ("Go deeper", "Hips level"). Rule-based, zero latency, zero cost |
| 🧠 **AI feedback** | Score, what went well, up to 3 fixes with timestamps and snapshots, severity (safety / form / minor) |
| 🖼 **What the AI saw** | The exact key frames sent, and why each was picked |
| 💬 **Coach chat (RAG)** | Ask "what should I focus on?" or "make me a plan". Grounded in an exercise knowledge base (embeddings + keyword retrieval) and your own history, with sources |
| 📈 **Progress** | Score-over-time charts per exercise, recurring vs fixed mistakes, "focus next time" notes |
| 📊 **AI stats** | Per-model calls, avg/p95 latency, tokens, cost, fallback rate; model picker; eval results |
| 🧪 **Eval harness** | [`tools/eval.html`](tools/eval.html) runs a labeled dataset through every model and scores them |
| 🔒 **Privacy** | Video never leaves the device; only text feedback is saved (localStorage) |

16 exercises across lower body, upper body and core, each with a Google Flow reference video of correct form.

## Evals

The harness runs each case through the real pipeline (MediaPipe → key frames → `/api/analyze`) for each model with fallback **off**,
then scores the answer. Dataset: [`evals/dataset.json`](evals/dataset.json). Details: [`evals/README.md`](evals/README.md).

<!-- EVAL_TABLE -->

## Run it locally

Needs Node 20+ and Chrome or Edge (the camera only works on `localhost` or `https`).

```bash
cp .env.example .env      # add OPENAI_API_KEY and/or TAMU_API_KEY
npm run dev               # http://localhost:8000
npm test                  # unit tests (no keys needed)
```

With no keys, Spotter runs in **demo mode** with sample feedback, so the whole flow still works.

## Deploy (Vercel, free tier)

1. Import this repo in Vercel (no build step; static files + `/api` functions).
2. Add environment variables: `OPENAI_API_KEY` and/or `TAMU_API_KEY`. Optional: `AI_MODEL_CHAIN`, `RATE_LIMIT_PER_HOUR`.
3. Deploy. `GET /api/health` shows which models are live (never the keys).

## Project layout

```
index.html, css/            single-page app (maroon/white theme)
js/app.js                   screens, routing, session flow, coach chat, stats, charts
js/pose.js                  MediaPipe pose tracking, angles, rep counting, snapshots
js/keyframes.js             key-frame selection
js/voice.js                 live voice coach (Web Speech API)
js/ai.js                    client for /api, demo-mode fallbacks
js/exercises.js             16 exercises: setup, fault tags, measured targets, fixes, cues
js/store.js                 localStorage: users, sessions, summaries, AI call log
api/analyze.js              form analysis endpoint
api/summary.js              per-exercise history summary
api/coach.js                RAG coach chat
api/health.js               which models are configured
api/_lib/providers.js       provider-agnostic LLM client, fallback chain, cost
api/_lib/analysis.js        prompt, JSON schema, validation, rules + LLM merge
api/_lib/kb.js              knowledge base + retrieval (embeddings, BM25 fallback)
api/_lib/http.js            rate limit, errors, structured logs
tools/eval.html             eval harness
evals/                      dataset, synthetic clips, results
tests/                      unit tests (node --test)
scripts/dev-server.mjs      zero-dependency local server that mimics Vercel
```

## Limitations and next steps

- Angles are 2D estimates from a side view (about ±10°); front-view faults like knee cave rely on the AI.
- The eval set covers good form, wrong exercise, no person and bad framing. It doesn't have labeled *fault* clips yet, so fault recall
  isn't measured. Next: record deliberate-fault clips and add them with `"kind": "fault"`.
- Demo accounts and localStorage instead of real auth.
- The mountain climber reference video is still missing.

## Credits

**Original Spotter (v1):** built by a Texas A&M team at a Google workshop:
[@YuyangZhao412](https://github.com/YuyangZhao412), [@sylvia-yyl](https://github.com/sylvia-yyl),
[@FrankZhao77](https://github.com/FrankZhao77) and [@mohamed-13](https://github.com/mohamed-13).
Original repo: [FrankZhao77/google-workshop](https://github.com/FrankZhao77/google-workshop). The full commit history is kept here.

**v2 rebuild:** [@mohamed-13](https://github.com/mohamed-13): backend and key handling, multi-provider AI layer, key-frame pipeline,
hybrid rules + LLM merge, structured outputs, live voice coach, eval harness, AI stats, RAG coach, progress charts, tests and CI.

Reference videos were generated with Google Flow. Not medical advice: stop if anything hurts.
