# Spotter: an AI form coach that runs in your browser

Spotter watches you train through your laptop webcam and tells you what to fix, like a spotter at the gym.
Pick an exercise, record a 15-second set (or upload one from your phone), and you get a form score, what you did well,
the top things to fix with the exact moment they happened, spoken cues *while* you train, and a coach you can chat with
about your own progress.

**Live demo: [spotter-ai-form-coach.vercel.app](https://spotter-ai-form-coach.vercel.app)** · Create a free account, or click **Try the demo** to see Alex's history, charts and coach notes. Use Chrome or Edge on a laptop; allow the camera, or upload a short side-view clip.

> Built originally by a Texas A&M team at a Google workshop (see [Credits](#credits)), then rebuilt as v2:
> a secure backend, a provider-agnostic AI layer, a hybrid rules + LLM pipeline, live voice coaching, an eval harness,
> observability, and a RAG coach.

| Feedback with measured angles | Progress and coach notes | Coach chat grounded in your history |
|---|---|---|
| ![Feedback screen](docs/screenshots/feedback.jpg) | ![History with score charts](docs/screenshots/history.jpg) | ![Coach chat](docs/screenshots/coach.jpg) |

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
    CHAIN --> LLM[Vision LLMs<br/>GPT-5.4 mini · GPT-4.1 mini<br/>Gemini 3.5 Flash · Claude Haiku 4.5]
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
5. **Provider-agnostic with fallback.** One OpenAI-compatible client talks to several providers and models. If a model is overloaded,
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
| 🎛 **Model picker** | Choose the model per analysis; every answer shows model, latency, tokens and cost |
| 🧪 **Eval harness** | [`tools/eval.html`](tools/eval.html) runs a labeled dataset through every model and scores them |
| 👤 **Accounts** | Email + password sign-up, email confirmation, password reset, account page. Data syncs across devices (Supabase) |
| 🔒 **Privacy** | Video never leaves the device; only text feedback is saved. Row-level security keeps every account to its own rows |

16 exercises across lower body, upper body and core, each with a Google Flow reference video of correct form.

## Evals

The harness runs each case through the real pipeline (MediaPipe → key frames → `/api/analyze`) for each model with fallback **off**,
then scores the answer. Dataset: [`evals/dataset.json`](evals/dataset.json). Details: [`evals/README.md`](evals/README.md).

<!-- EVAL_TABLE -->
**37 cases × 5 models**, prompt `v2`, run 2026-12-14:

| Model | Overall | Valid JSON | Good form ≥ 7 | False faults / good clip | Wrong exercise caught | No person / bad framing caught | p50 latency | Tokens | Cost / analysis |
|---|---|---|---|---|---|---|---|---|---|
| Gemini 3.5 Flash | **100%** | 100% | 100% | 0.00 | 100% | 100% | 6.6 s | 3,328 | free |
| GPT-5.4 mini | **100%** | 100% | 100% | 0.47 | 100% | 100% | 1.0 s | 2,016 | $0.0015 |
| GPT-4.1 mini | **100%** | 100% | 100% | 0.93 | 100% | 100% | 1.8 s | 2,355 | $0.0009 |
| GPT-5.4 mini | **97%** | 100% | 100% | 0.33 | 93% | 100% | 2.3 s | 1,971 | free |
| Claude Haiku 4.5 | **92%** | 100% | 100% | 1.27 | 80% | 100% | 3.3 s | 2,263 | free |

**What the evals changed.** The first run (`v1`) found two failure modes: models scored a squat video as a "bad push-up" instead of flagging the wrong exercise, and with the legs cropped out of frame they still reported leg faults they couldn't see. `v2` (1) makes the model name what it sees (`observedExercise`) before judging form, (2) tells it never to guess about hidden joints, and (3) adds a deterministic framing guard: if MediaPipe tracked the full body in under 25% of frames, Spotter asks you to re-frame instead of calling the model. Wrong exercise caught: GPT-5.4 mini 47% → 93% · Gemini 3.5 Flash 100% → 100% · Claude Haiku 4.5 73% → 80% · GPT-5.4 mini 40% → 100% · GPT-4.1 mini 100% → 100%.

Caveats, honestly: in `v2` the no-person and bad-framing cases are mostly caught by the framing guard before any model is called, so that column measures the *system*; the baseline shows how the models do on their own. False faults on good-form clips went up slightly for the GPT models, a trade-off to watch. Each category has 7-15 cases, so treat differences of one or two cases as noise.

<details><summary>Baseline run (v1)</summary>

| Model | Overall | Valid JSON | Good form ≥ 7 | False faults / good clip | Wrong exercise caught | No person / bad framing caught | p50 latency | Tokens | Cost / analysis |
|---|---|---|---|---|---|---|---|---|---|
| Gemini 3.5 Flash | **100%** | 100% | 100% | 0.07 | 100% | 100% | 8.6 s | 3,557 | free |
| GPT-4.1 mini | **86%** | 100% | 100% | 1.00 | 100% | 29% | 2.3 s | 2,238 | $0.0010 |
| Claude Haiku 4.5 | **81%** | 100% | 100% | 1.00 | 73% | 57% | 3.6 s | 2,083 | free |
| GPT-5.4 mini | **65%** | 100% | 100% | 0.27 | 47% | 29% | 2.6 s | 1,846 | free |
| GPT-5.4 mini | **62%** | 100% | 100% | 0.27 | 40% | 29% | 1.2 s | 1,879 | $0.0018 |
</details>

GPT-5.4 mini is listed twice: the same model served through two different API endpoints, evaluated independently. "Free" rows ran on an endpoint with no per-token cost; paid rows use OpenAI list prices. Fault recall needs labeled fault clips, which the dataset doesn't have yet (see Limitations).
<!-- /EVAL_TABLE -->

## Run it locally

Needs Node 20+ and Chrome or Edge (the camera only works on `localhost` or `https`).

```bash
cp .env.example .env      # add your API key(s), see .env.example
npm run dev               # http://localhost:8000
npm test                  # unit tests (no keys needed)
```

With no keys, Spotter runs in **demo mode** with sample feedback, so the whole flow still works.
Without Supabase settings, sign-up is hidden and only the demo account is offered.

### Accounts (optional, free)

1. Create a project at [supabase.com](https://supabase.com) and run [`supabase/schema.sql`](supabase/schema.sql) in the SQL Editor.
   It creates two tables with row-level security, so each user can only read and write their own rows.
2. Authentication → URL Configuration: set the Site URL to your deployed URL and add `http://localhost:8000` as a redirect URL.
3. Put `SUPABASE_URL` and the **publishable** key (`SUPABASE_ANON_KEY`) in `.env`. Never the secret key: `/api/health`
   refuses to serve one.

## Deploy (Vercel, free tier)

1. Import this repo in Vercel (no build step; static files + `/api` functions).
2. Add environment variables: `OPENAI_API_KEY` (and any other provider key listed in `.env.example`), plus `SUPABASE_URL` and `SUPABASE_ANON_KEY` for accounts. Optional: `AI_MODEL_CHAIN`, `RATE_LIMIT_PER_HOUR`.
3. Deploy. `GET /api/health` shows which models are live and the public Supabase config (never the AI keys).

## Project layout

```
index.html, css/            single-page app (maroon/white theme)
js/app.js                   screens, routing, session flow, coach chat, charts
js/pose.js                  MediaPipe pose tracking, angles, rep counting, snapshots
js/keyframes.js             key-frame selection
js/voice.js                 live voice coach (Web Speech API)
js/ai.js                    client for /api, demo-mode fallbacks
js/exercises.js             16 exercises: setup, fault tags, measured targets, fixes, cues
js/auth.js                  sign-up, log-in, password reset (Supabase Auth, PKCE)
js/store.js                 sessions + coach notes: Supabase for accounts, localStorage for the demo
api/analyze.js              form analysis endpoint
api/summary.js              per-exercise history summary
api/coach.js                RAG coach chat
api/health.js               which models are configured, public Supabase config
supabase/schema.sql         tables + row-level security policies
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
- The mountain climber reference video is still missing.

## Credits

**Original Spotter (v1):** built by a Texas A&M team at a Google workshop:
[@YuyangZhao412](https://github.com/YuyangZhao412), [@sylvia-yyl](https://github.com/sylvia-yyl),
[@FrankZhao77](https://github.com/FrankZhao77) and [@mohamed-13](https://github.com/mohamed-13).
Original repo: [FrankZhao77/google-workshop](https://github.com/FrankZhao77/google-workshop). The full commit history is kept here.

**v2 rebuild:** [@mohamed-13](https://github.com/mohamed-13): backend and key handling, multi-provider AI layer, key-frame pipeline,
hybrid rules + LLM merge, structured outputs, live voice coach, eval harness, RAG coach, progress charts, tests and CI.

Reference videos were generated with Google Flow. Not medical advice: stop if anything hurts.
