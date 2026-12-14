// Spotter: screens, routing, and the session flow.
// Routes: #login #signup #forgot #reset #account #home #pick #session #summary/{id} #history #history/{id} #coach

import * as store from "./store.js";
import { EXERCISES, CATEGORIES, getExercise } from "./exercises.js";
import { Recorder, countdown, beep } from "./recorder.js";
import * as ai from "./ai.js";
import * as pose from "./pose.js";
import * as voice from "./voice.js";
import * as auth from "./auth.js";

const RECORD_SECONDS = 15;
const COUNTDOWN_SECONDS = 5;

const app = document.getElementById("app");
const recorder = new Recorder();

/** The session in progress (in memory only; clips are never written to storage). */
let session = null;
/** Exercises chosen on the picker. */
let picked = new Set();
/** Picker filters: category ("All" or one of CATEGORIES) and equipment ("Any" or a type). */
let pickCategory = "All";
let pickEquipment = "Any";
const EQUIPMENT = ["Any", ...new Set(EXERCISES.map((e) => e.equipment))];
const equipIcon = { None: "🙌", Dumbbell: "🏋️", Bench: "🪑", Wall: "🧱" };

// ---- helpers ------------------------------------------------------------

const esc = (v) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const $ = (sel) => app.querySelector(sel);
const $$ = (sel) => [...app.querySelectorAll(sel)];
const scoreClass = (s) => (s >= 8 ? "good" : s >= 5 ? "mid" : "low");
const fmtDate = (iso) => new Date(iso).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
const trendLabel = { improving: "↗ Improving", steady: "→ Steady", declining: "↘ Needs focus" };

function go(hash) {
  if (location.hash === `#${hash}`) route();
  else location.hash = hash;
}

function on(sel, event, fn) {
  const el = typeof sel === "string" ? $(sel) : sel;
  if (el) el.addEventListener(event, fn);
}

function header(user) {
  if (!user) {
    return `<header class="topbar"><span class="brand"><span class="brand-mark">S</span> Spotter</span></header>`;
  }
  return `<header class="topbar">
    <a class="brand" href="#home"><span class="brand-mark">S</span> Spotter</a>
    <nav>
      <a href="#home">Home</a>
      <a href="#history">History</a>
      <a href="#coach">Coach</a>
      ${user.demo ? `<span class="user-chip" title="Demo account: data stays in this browser">${esc(user.name)} · demo</span>` : `<a class="user-chip" href="#account" title="${esc(user.email)}">${esc(user.name)}</a>`}
      <button class="link" data-action="logout">Log out</button>
    </nav>
  </header>`;
}

/** Frees video decoders before a screen is replaced (16 picker thumbnails can otherwise starve MediaPipe). */
function releaseVideos(root) {
  root.querySelectorAll("video").forEach((v) => {
    try {
      v.pause();
      if (v.srcObject) v.srcObject = null;
      else if (v.getAttribute("src")) {
        v.removeAttribute("src");
        v.load();
      }
    } catch {
      /* ignore */
    }
  });
}

function render(user, html) {
  releaseVideos(app);
  app.innerHTML = `${header(user)}<main>${html}</main>`;
  on("[data-action=logout]", "click", async () => {
    store.setCurrentUser(null);
    await auth.signOut();
    go("login");
  });
  wireReferenceVideos();
  window.scrollTo(0, 0);
}

/** A reference video that turns into a placeholder if the Flow clip isn't in /videos/ yet. */
function refVideo(src, { thumb = false } = {}) {
  const attrs = thumb
    ? `src="${esc(src)}#t=0.8" muted playsinline preload="metadata"`
    : `src="${esc(src)}" muted playsinline autoplay loop controls preload="auto"`;
  return `<video data-ref ${attrs}></video>
    <div class="video-missing" hidden><div>Reference video coming soon<br /><code>${esc(src)}</code></div></div>`;
}

function wireReferenceVideos(root = app) {
  root.querySelectorAll("video[data-ref]").forEach((v) => {
    const showMissing = () => {
      v.hidden = true;
      if (v.nextElementSibling) v.nextElementSibling.hidden = false;
    };
    v.addEventListener("error", showMissing);
    if (v.error) showMissing();
  });
}

function modal(inner) {
  const el = document.createElement("div");
  el.className = "modal-backdrop";
  el.innerHTML = `<div class="modal" role="dialog" aria-modal="true">${inner}</div>`;
  document.body.appendChild(el);
  const close = () => {
    releaseVideos(el);
    el.remove();
  };
  el.addEventListener("click", (e) => {
    if (e.target === el || e.target.closest("[data-close]")) close();
  });
  wireReferenceVideos(el);
  return { el, close };
}

function demoBanner() {
  return ai.keyReady()
    ? ""
    : `<p class="banner small"><strong>Demo mode:</strong> ${ai.models().length ? "you picked sample feedback" : "no AI model is configured on the server"}, so Spotter shows sample feedback.</p>`;
}

// ---- router -------------------------------------------------------------

const PUBLIC_ROUTES = { login: () => viewAuth("login"), signup: () => viewAuth("signup"), forgot: () => viewAuth("forgot") };

function route() {
  const [name = "", param] = location.hash.slice(1).split("/");
  const user = store.getCurrentUser();
  if (name !== "session") discardSession();
  if (auth.isRecovering()) return viewResetPassword();
  if (!user) return PUBLIC_ROUTES[name] ? PUBLIC_ROUTES[name]() : go("login");

  switch (name) {
    case "login":
    case "signup":
    case "forgot": return go("home");
    case "account": return user.demo ? go("home") : viewAccount(user);
    case "pick": return viewPick(user);
    case "session": return session ? viewSession(user) : go("home");
    case "summary": return viewSummary(user, param);
    case "history": return param ? viewSessionDetail(user, param) : viewHistory(user);
    case "coach": return viewCoach(user);
    default: return viewHome(user);
  }
}

// ---- sign up / log in / password reset ------------------------------------

/** One card for log in, sign up and "forgot password", plus the one-click demo. */
function viewAuth(mode) {
  const enabled = auth.authEnabled();
  const titles = { login: "Log in", signup: "Create your account", forgot: "Reset your password" };
  const form = !enabled
    ? `<p class="muted small">Accounts aren't set up on this server yet. You can still try the demo.</p>`
    : `<form id="auth-form" class="auth-form" novalidate>
        ${mode === "signup" ? `<label class="field">Name <input id="name" autocomplete="name" maxlength="40" required placeholder="What should Spotter call you?" /></label>` : ""}
        <label class="field">Email <input id="email" type="email" autocomplete="email" required placeholder="you@example.com" /></label>
        ${mode !== "forgot" ? `<label class="field">Password <input id="password" type="password" autocomplete="${mode === "signup" ? "new-password" : "current-password"}" minlength="8" required placeholder="${mode === "signup" ? "At least 8 characters" : ""}" /></label>` : ""}
        <p class="form-msg" id="msg" role="status" hidden></p>
        <button class="btn primary big" style="width:100%">${mode === "login" ? "Log in" : mode === "signup" ? "Create account" : "Send reset link"}</button>
      </form>
      <p class="small auth-links">${
        mode === "login"
          ? `New here? <a href="#signup">Create an account</a> · <a href="#forgot">Forgot password?</a>`
          : mode === "signup"
            ? `Already have an account? <a href="#login">Log in</a>`
            : `<a href="#login">Back to log in</a>`
      }</p>`;
  render(null, `
    <section class="card narrow center">
      <h1>${mode === "login" ? "Your AI spotter at the Rec" : esc(titles[mode])}</h1>
      ${mode === "login" ? `<p class="muted">Record a 15-second set on your laptop and get instant, specific feedback on your form.</p>` : ""}
      ${form}
      <div class="divider"><span>or</span></div>
      <button class="btn big" id="demo" style="width:100%">Try the demo (no account)</button>
      <p class="hint">The demo logs you in as Alex, who has a few past sessions. Demo data stays in this browser.</p>
    </section>`);

  on("#demo", "click", () => {
    store.setCurrentUser(store.DEMO_USER.id);
    go("home");
  });

  const f = $("#auth-form");
  if (!f) return;
  const msg = (text, ok = false) => {
    const el = $("#msg");
    el.hidden = !text;
    el.textContent = text || "";
    el.className = `form-msg ${ok ? "ok" : "err"}`;
  };
  $(mode === "signup" ? "#name" : "#email")?.focus();
  const notice = auth.takeLinkNotice();
  if (notice) msg(notice, true);
  f.addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = $("#name")?.value.trim() || "";
    const email = $("#email").value.trim();
    const password = $("#password")?.value || "";
    if (mode === "signup" && !name) return msg("Enter your name.");
    if (!/^\S+@\S+\.\S+$/.test(email)) return msg("Enter a valid email address.");
    if (mode !== "forgot" && password.length < 8) return msg("Passwords need at least 8 characters.");
    const btn = f.querySelector("button");
    btn.disabled = true;
    msg("");
    try {
      if (mode === "login") {
        await auth.signIn({ email, password });
        return go("home");
      }
      if (mode === "signup") {
        const { needsConfirmation } = await auth.signUp({ name, email, password });
        if (!needsConfirmation) return go("home");
        f.reset();
        return msg(`Almost done: we sent a confirmation link to ${email}. Open it on this device to finish signing up.`, true);
      }
      await auth.sendPasswordReset(email);
      msg(`If an account exists for ${email}, a reset link is on its way.`, true);
    } catch (err) {
      msg(err.message);
    } finally {
      btn.disabled = false;
    }
  });
}

/** Shown after the user opens a password-reset link from their email. */
function viewResetPassword() {
  render(null, `
    <section class="card narrow center">
      <h1>Choose a new password</h1>
      <form id="reset-form" class="auth-form">
        <label class="field">New password <input id="password" type="password" autocomplete="new-password" minlength="8" required placeholder="At least 8 characters" /></label>
        <p class="form-msg" id="msg" role="status" hidden></p>
        <button class="btn primary big" style="width:100%">Save password</button>
      </form>
    </section>`);
  $("#password").focus();
  on("#reset-form", "submit", async (e) => {
    e.preventDefault();
    const el = $("#msg");
    const pw = $("#password").value;
    if (pw.length < 8) return Object.assign(el, { hidden: false, textContent: "Passwords need at least 8 characters.", className: "form-msg err" });
    try {
      await auth.updatePassword(pw);
      go("home");
    } catch (err) {
      Object.assign(el, { hidden: false, textContent: err.message, className: "form-msg err" });
    }
  });
}

// ---- account ---------------------------------------------------------------

function viewAccount(user) {
  const sessions = store.getSessions(user.id).length;
  render(user, `
    <section class="narrow-wide">
      <span class="eyebrow">Account</span>
      <h1>${esc(user.name)}</h1>
      <p class="muted">${esc(user.email)} · ${sessions} saved session${sessions === 1 ? "" : "s"}</p>
      <form class="panel auth-form" id="name-form">
        <h3>Your name</h3>
        <label class="field" style="margin-top:0"><input id="name" value="${esc(user.name)}" maxlength="40" required /></label>
        <button class="btn">Save name</button> <span class="form-msg" id="name-msg" hidden></span>
      </form>
      <div class="panel">
        <h3>Password</h3>
        <p class="muted small">We'll email you a link to choose a new password.</p>
        <button class="btn" id="reset-pw">Send password reset email</button> <span class="form-msg" id="pw-msg" hidden></span>
      </div>
      <div class="panel">
        <h3>Your data</h3>
        <p class="muted small">Spotter saves only text feedback (scores, fixes, coach notes) in your account. Videos never leave your device.</p>
        <button class="btn danger" id="wipe">Delete all my sessions and coach notes</button> <span class="form-msg" id="wipe-msg" hidden></span>
      </div>
    </section>`);
  const show = (id, text, ok) => Object.assign($(id), { hidden: false, textContent: text, className: `form-msg ${ok ? "ok" : "err"}` });
  on("#name-form", "submit", async (e) => {
    e.preventDefault();
    const name = $("#name").value.trim();
    if (!name) return show("#name-msg", "Enter a name.");
    try {
      await auth.updateName(name);
      viewAccount(store.getCurrentUser());
      show("#name-msg", "Saved.", true);
    } catch (err) {
      show("#name-msg", err.message);
    }
  });
  on("#reset-pw", "click", async () => {
    try {
      await auth.sendPasswordReset(user.email);
      show("#pw-msg", `Sent to ${user.email}.`, true);
    } catch (err) {
      show("#pw-msg", err.message);
    }
  });
  on("#wipe", "click", async () => {
    if (!confirm("Delete all your saved sessions and coach notes? This can't be undone.")) return;
    try {
      await store.deleteCloudData();
      viewAccount(store.getCurrentUser());
      show("#wipe-msg", "Deleted.", true);
    } catch (err) {
      show("#wipe-msg", err.message);
    }
  });
}

/** Small toast for background save errors (e.g. the network dropped while saving a session). */
function toast(text) {
  const el = document.createElement("div");
  el.className = "toast";
  el.textContent = text;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 6000);
}

// ---- home (B1, B2) ------------------------------------------------------

function viewHome(user) {
  const count = store.getSessions(user.id).length;
  const latest = store.getLatestFocus(user.id);
  render(user, `
    <section class="hero">
      <span class="eyebrow">Spotter</span>
      <h1>Welcome back, ${esc(user.name)}</h1>
      <p class="muted">${count ? `${count} session${count === 1 ? "" : "s"} completed. Keep it up.` : "Ready for your first session? It takes about 5 minutes."}</p>
      ${latest ? `<div class="tip"><span class="tip-label">Focus for next time · ${esc(getExercise(latest.exerciseId)?.name || "")}</span><p>${esc(latest.focusNextTime)}</p></div>` : ""}
      <div class="actions">
        <button class="btn primary big" id="start">Start Session</button>
        <a class="btn big" href="#history">View History</a>
      </div>
      ${demoBanner()}
    </section>`);
  on("#start", "click", () => {
    if (store.hasAcceptedDisclaimer(user.id)) {
      picked = new Set();
      go("pick");
    } else {
      showDisclaimer(user);
    }
  });
}

// ---- disclaimer (H1) ----------------------------------------------------

function showDisclaimer(user) {
  const m = modal(`
    <h2>Before you start</h2>
    <p>Spotter gives general form tips from AI. <strong>It is not medical advice</strong> and can make mistakes.</p>
    <ul>
      <li>Stop right away if you feel pain, dizziness, or discomfort.</li>
      <li>Warm up first and work at your own level.</li>
      <li>If you have an injury or health condition, check with a professional first.</li>
    </ul>
    <p class="muted small">🔒 Your video never leaves your device. Pose tracking runs in your browser, and only a few still frames are sent to the AI model for feedback. Only the text feedback is saved.</p>
    <div class="actions"><button class="btn" data-close>Cancel</button><button class="btn primary" id="agree">I understand</button></div>`);
  m.el.querySelector("#agree").addEventListener("click", () => {
    store.acceptDisclaimer(user.id);
    m.close();
    picked = new Set();
    go("pick");
  });
}

// ---- exercise picker (B3, B4) -------------------------------------------

function viewPick(user) {
  const visible = EXERCISES.filter(
    (ex) => (pickCategory === "All" || ex.category === pickCategory) && (pickEquipment === "Any" || ex.equipment === pickEquipment)
  );
  const countIn = (cat) => (cat === "All" ? EXERCISES.length : EXERCISES.filter((e) => e.category === cat).length);
  const pickedNames = EXERCISES.filter((e) => picked.has(e.id)).map((e) => e.name);
  const scrollY = window.scrollY;

  render(user, `
    <section>
      <span class="eyebrow">New session</span>
      <h1>Pick today's exercises</h1>
      <p class="muted">Choose one or more. You'll record a 15-second set of each.</p>

      <div class="filters">
        <div class="chips" role="tablist" aria-label="Body area">
          ${["All", ...CATEGORIES].map((c) => `
            <button class="chip ${c === pickCategory ? "active" : ""}" data-cat="${esc(c)}" role="tab" aria-selected="${c === pickCategory}">
              ${esc(c)} <span class="chip-n">${countIn(c)}</span>
            </button>`).join("")}
        </div>
        <label class="equip-filter">Equipment
          <select id="equip">${EQUIPMENT.map((e) => `<option ${e === pickEquipment ? "selected" : ""}>${esc(e)}</option>`).join("")}</select>
        </label>
      </div>

      ${visible.length ? `<div class="grid">
        ${visible.map((ex) => `
          <article class="ex-card ${picked.has(ex.id) ? "selected" : ""}" data-id="${ex.id}" tabindex="0" role="button" aria-pressed="${picked.has(ex.id)}">
            <div class="thumb">
              ${refVideo(ex.video, { thumb: true })}
              ${picked.has(ex.id) ? `<span class="picked-badge">✓</span>` : ""}
            </div>
            <div class="ex-body">
              <div class="tags">
                <span class="tag-cat">${esc(ex.category)}</span>
                <span class="tag-eq">${equipIcon[ex.equipment] || ""} ${esc(ex.equipment === "None" ? "No equipment" : ex.equipment)}</span>
                ${ex.hold ? `<span class="tag-eq">⏱ Hold</span>` : ""}
              </div>
              <h3>${esc(ex.name)}</h3>
              <p class="muted small" style="margin:0">${esc(ex.blurb)}</p>
              <div class="row">
                <button class="btn small" data-preview="${ex.id}">▶ Preview</button>
                <span class="check">${picked.has(ex.id) ? "✓ Selected" : "Tap to select"}</span>
              </div>
            </div>
          </article>`).join("")}
      </div>` : `<div class="empty panel"><p>No exercises match these filters.</p></div>`}

      <div class="sticky-actions">
        <div class="picked-summary">
          <strong>${picked.size}</strong> selected${pickedNames.length ? `<span class="muted small"> · ${pickedNames.map(esc).join(", ")}</span>` : ""}
        </div>
        <div class="row" style="margin:0">
          ${picked.size ? `<button class="btn ghost small" id="clear">Clear</button>` : ""}
          <button class="btn primary big" id="go" ${picked.size ? "" : "disabled"}>Start session →</button>
        </div>
      </div>
    </section>`);
  window.scrollTo(0, scrollY); // keep position when toggling cards

  $$(".chip").forEach((chip) =>
    chip.addEventListener("click", () => {
      pickCategory = chip.dataset.cat;
      viewPick(user);
    })
  );
  on("#equip", "change", (e) => {
    pickEquipment = e.target.value;
    viewPick(user);
  });
  on("#clear", "click", () => {
    picked = new Set();
    viewPick(user);
  });

  $$(".ex-card").forEach((card) => {
    const toggle = () => {
      const id = card.dataset.id;
      picked.has(id) ? picked.delete(id) : picked.add(id);
      viewPick(user);
    };
    card.addEventListener("click", (e) => {
      const previewBtn = e.target.closest("[data-preview]");
      if (previewBtn) {
        e.stopPropagation();
        showPreview(getExercise(previewBtn.dataset.preview));
      } else {
        toggle();
      }
    });
    card.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        toggle();
      }
    });
  });

  on("#go", "click", () => startSession(EXERCISES.filter((ex) => picked.has(ex.id)).map((ex) => ex.id)));
}

function showPreview(ex) {
  modal(`
    <h2>${esc(ex.name)}</h2>
    <div class="video-box">${refVideo(ex.video)}</div>
    <div class="cues">${ex.cues.map((c) => `<span class="cue">${esc(c)}</span>`).join("")}</div>
    <div class="actions"><button class="btn primary" data-close>Close</button></div>`);
}

// ---- session flow (C1-C6, D1-D5, E1-E2, F1-F4) ---------------------------

function startSession(ids) {
  session = { ids, index: 0, results: [], phase: "setup", clip: null, analysis: null, message: null, urls: [], measurements: null, frames: [] };
  pose.loadPose().catch(() => {}); // start downloading MediaPipe while the user sets up
  go("session");
}

function discardSession() {
  if (!session) return;
  voice.stopVoice();
  recorder.close();
  session.urls.forEach((u) => URL.revokeObjectURL(u)); // H2: clips never leave memory
  session = null;
}

function setClip(blob) {
  const url = URL.createObjectURL(blob);
  session.urls.push(url);
  session.clip = { blob, url };
}

function setPhase(user, phase, extra = {}) {
  Object.assign(session, { phase }, extra);
  viewSession(user);
}

function progressBar() {
  return `<div class="progress">${session.ids
    .map((_, i) => `<span class="${i < session.index ? "done" : i === session.index ? "current" : ""}"></span>`)
    .join("")}</div>`;
}

function viewSession(user) {
  if (session.phase === "finishing") {
    return render(user, `<div class="center-block"><div class="spinner"></div><h2>Saving your session…</h2><p class="muted">Updating your coach notes for next time.</p></div>`);
  }
  const ex = getExercise(session.ids[session.index]);
  const head = `
    <div class="session-head">
      <div>
        <span class="eyebrow">Exercise ${session.index + 1} of ${session.ids.length}</span>
        <h1>${esc(ex.name)}</h1>
        ${progressBar()}
      </div>
    </div>`;

  const body = {
    setup: () => setupView(ex),
    review: () => reviewView(),
    analyzing: () => `<div class="center-block"><div class="spinner"></div><h2>Spotter is reviewing your set…</h2><p class="muted">This usually takes 5–30 seconds. If Google's servers are busy, Spotter switches to a faster model automatically.</p></div>`,
    invisible: () => noticeView("📷", "Spotter couldn't see you clearly", session.message, true),
    error: () => noticeView("⚠️", "Something went wrong", session.message, false),
    feedback: () => feedbackView(ex, session.analysis),
  }[session.phase]();

  render(user, `<section class="session">${head}${body}</section>`);
  wireSession(user, ex);
}

function setupView(ex) {
  return `
    <div class="stage-wrap">
      <div class="stage ${ex.orientation}">
        <video id="live" class="mirror" autoplay muted playsinline></video>
        <div class="outline"><span>Fit your whole body inside</span></div>
        <canvas class="pose-canvas" id="pose-canvas"></canvas>
        <div class="pose-hud" id="pose-hud" hidden></div>
        <div class="frame-pill" id="frame-pill">Starting camera…</div>
        <div class="overlay" id="overlay" hidden></div>
        <div class="rec" id="rec" hidden><span class="dot"></span> REC <span id="rec-time">${RECORD_SECONDS}</span>s</div>
        <div class="cam-error" id="cam-error" hidden></div>
      </div>
      <aside class="side">
        ${ex.equipment !== "None" ? `<p class="equip-note">${equipIcon[ex.equipment] || ""} You'll need: <strong>${esc(ex.equipment === "Bench" ? "a bench or sturdy box" : ex.equipment === "Wall" ? "a clear wall" : "a light dumbbell")}</strong></p>` : ""}
        <h3>Set up your camera</h3>
        <ul>${ex.setupTips.map((t) => `<li>${esc(t)}</li>`).join("")}</ul>
        <p class="muted small">${ex.hold ? "Hold the plank for the full 15 seconds." : "Do slow, controlled reps for the full 15 seconds."} Recording starts after a ${COUNTDOWN_SECONDS}-second countdown and stops on its own.</p>
        ${voice.voiceSupported() ? `<label class="toggle"><input type="checkbox" id="voice" ${voice.voiceEnabled() ? "checked" : ""} /> 🔊 Voice coach: rep counts and form cues while you train</label>` : ""}
        <div class="stack">
          <button class="btn primary big" id="record" disabled>● Start</button>
          <label class="btn file-btn">⬆ Upload a video instead<input type="file" id="upload" accept="video/*" /></label>
          <button class="btn ghost" id="skip">Skip this exercise</button>
        </div>
      </aside>
    </div>`;
}

function reviewView() {
  return `
    <div class="stage-wrap">
      <div class="stage">
        <video id="clip" class="contain" src="${session.clip.url}" controls autoplay muted loop playsinline></video>
        <canvas class="pose-canvas" id="clip-canvas"></canvas>
      </div>
      <aside class="side">
        <h3>Check your clip</h3>
        <p class="muted">Is your whole body visible from head to feet? If not, re-record before analyzing.</p>
        <p class="measure-status" id="measure-status">${measureStatusText()}</p>
        ${modelPicker()}
        <div class="stack">
          <button class="btn primary big" id="analyze">Analyze my form</button>
          <button class="btn" id="rerecord">↺ Re-record</button>
          <button class="btn ghost" id="skip">Skip this exercise</button>
        </div>
        ${demoBanner()}
      </aside>
    </div>`;
}

/** Model picker (models come from /api/health; the server holds the keys). */
function modelPicker() {
  const opts = [...ai.models().map((m) => ({ id: m.id, label: m.label })), { id: ai.SAMPLE_MODEL, label: ai.modelLabel(ai.SAMPLE_MODEL) }];
  const cur = ai.currentModel();
  return `<label class="field small">AI model
    <select id="model">${opts.map((o) => `<option value="${esc(o.id)}" ${o.id === cur ? "selected" : ""}>${esc(o.label)}</option>`).join("")}</select>
  </label>`;
}

function measureStatusText() {
  const m = session?.measurements;
  if (session?.measuring) return "📐 Measuring your form with MediaPipe…";
  if (!m) return session?.measureFailed ? "📐 Pose measurements unavailable for this clip." : "";
  const parts = [m.reps != null ? `${m.reps} reps counted` : "hold tracked", `body tracked in ${m.detectedPct}% of frames`];
  return `📐 MediaPipe: ${parts.join(" · ")}`;
}

/** "Measured by MediaPipe" panel for the feedback and history screens. */
function measuredPanel(m) {
  if (!m) return "";
  const statName = { min: "lowest", max: "highest", avg: "average" };
  const items = [];
  if (m.reps != null) items.push(`<div class="m-item"><span class="m-val">${m.reps}</span><span class="m-label">reps counted</span></div>`);
  for (const x of m.metrics) {
    const stat = x.target?.stat || "min";
    const cls = x.met === true ? "ok" : x.met === false ? "bad" : "";
    items.push(`<div class="m-item ${cls}">
      <span class="m-val">${x[stat]}°</span>
      <span class="m-label">${esc(x.label)} · ${statName[stat]}</span>
      ${x.target ? `<span class="m-target">${x.met ? "✓" : "✗"} ${esc(x.target.text)}</span>` : `<span class="m-target muted">range ${x.min}°–${x.max}°</span>`}
    </div>`);
  }
  const lowTracking = m.detectedPct < 50
    ? `<p class="small" style="color:var(--mid);margin:10px 0 0">⚠ Your full body was only visible in ${m.detectedPct}% of frames, so these numbers may be off.</p>`
    : "";
  return `<div class="panel measured">
    <h3>📐 Measured by MediaPipe</h3>
    <div class="m-grid">${items.join("")}</div>
    ${lowTracking}
    <p class="muted small" style="margin:10px 0 0">Joint angles tracked on your device from a side view (2D estimates, about ±10°).</p>
  </div>`;
}

function noticeView(icon, title, message, visibility) {
  return `
    <div class="panel notice">
      <div class="big-icon">${icon}</div>
      <h2>${esc(title)}</h2>
      <p>${esc(message)}</p>
      <div class="actions" style="justify-content:center">
        ${visibility ? "" : `<button class="btn primary" id="retry">Try again</button>`}
        <button class="btn ${visibility ? "primary" : ""}" id="rerecord">↺ Re-record</button>
        ${visibility ? "" : `<button class="btn" id="use-sample">Use sample feedback</button>`}
        <button class="btn ghost" id="skip">Skip this exercise</button>
      </div>
    </div>`;
}

/** "0:05" / "1:02.5" / "5" → seconds. */
function parseTimestamp(ts) {
  const m = String(ts ?? "").match(/(\d+):(\d{1,2}(?:\.\d+)?)/);
  if (m) return Number(m[1]) * 60 + Number(m[2]);
  const n = parseFloat(ts);
  return Number.isFinite(n) ? n : null;
}

/** The captured frame closest to a timestamp (within 1.5 s), or null. */
function frameAt(frames, ts) {
  const t = parseTimestamp(ts);
  if (t == null || !frames?.length) return null;
  let best = null;
  for (const f of frames) if (f.img && (!best || Math.abs(f.t - t) < Math.abs(best.t - t))) best = f;
  return best && Math.abs(best.t - t) <= 1.5 ? best : null;
}

function feedbackBody(a, ex, frames = null) {
  const reps = a.repsObserved != null ? `${a.repsObserved} reps observed` : ex.hold ? "Plank hold" : "";
  return `
    <div class="panel">
      <div class="score-row">
        <div class="score ${scoreClass(a.score)}"><span>${a.score}</span><small>/10</small></div>
        <div>
          <h2>Form score</h2>
          <p class="muted" style="margin:0">${esc(reps)} ${a.mode === "sample" ? `<span class="tag">sample feedback</span>` : ""}</p>
          ${metaLine(a.meta)}
        </div>
      </div>
    </div>
    ${measuredPanel(a.measurements)}
    ${a.good.length ? `<div class="panel"><h3>What you did well</h3><ul class="good-list">${a.good.map((g) => `<li>${esc(g)}</li>`).join("")}</ul></div>` : ""}
    <div class="panel">
      <h3>What to fix</h3>
      ${a.issues.length
        ? a.issues.map((i, n) => {
          const shot = frameAt(frames, i.timestamp);
          return `
          <div class="issue">
            <span class="issue-n">${n + 1}</span>
            <div class="issue-text">
              <p><strong>${esc(i.problem)}</strong>${i.timestamp ? ` <span class="ts">at ${esc(i.timestamp)}</span>` : ""}${sourceBadge(i)}</p>
              <p class="fix">Fix: ${esc(i.fix)}</p>
            </div>
            ${shot ? `<button class="issue-shot" data-caption="${esc(`${i.problem} (at ${i.timestamp})`)}" data-fix="${esc(i.fix)}" title="Click to enlarge">
              <img src="${shot.img}" alt="Your form at ${esc(i.timestamp)}" />
              <span class="shot-ts">📐 ${esc(i.timestamp)}</span>
            </button>` : ""}
          </div>`;
        }).join("")
        : `<p style="margin:0">No major issues spotted. Great set!</p>`}
    </div>
    ${a.liveCues?.length ? `<div class="panel"><h3>🔊 Live cues during your set</h3><div class="cues">${a.liveCues.map((c) => `<span class="cue">${esc(c.text)}</span>`).join("")}</div></div>` : ""}
    ${keyFramesPanel(a.keyFrames)}`;
}

function metaLine(meta) {
  if (!meta) return "";
  const bits = [
    `Analyzed by ${esc(meta.label || meta.model)}`,
    meta.latencyMs != null ? `${(meta.latencyMs / 1000).toFixed(1)} s` : null,
    meta.inputTokens != null ? `${(meta.inputTokens + (meta.outputTokens || 0)).toLocaleString()} tokens` : null,
    meta.costUsd != null ? (meta.costUsd ? `$${meta.costUsd.toFixed(4)}` : "free") : null,
    meta.frames ? `${meta.frames} key frames` : null,
    meta.fallback ? "⚠ used fallback model" : null,
  ].filter(Boolean);
  return `<p class="meta-line">${bits.join(" · ")}</p>`;
}

function sourceBadge(i) {
  if (i.source === "measured") return ` <span class="src measured" title="Found by MediaPipe angle check">📐 measured</span>`;
  if (i.source === "ai+measured") return ` <span class="src both" title="Seen by the AI and confirmed by MediaPipe">✓ AI + measured</span>`;
  return "";
}

/** The exact stills that were sent to the model, with why each was picked. */
function keyFramesPanel(frames) {
  if (!frames?.length) return "";
  return `<details class="panel keyframes">
    <summary><h3 style="display:inline">🖼 What the AI saw (${frames.length} key frames)</h3></summary>
    <p class="muted small">Spotter doesn't upload your video. MediaPipe picks the most useful frames (the bottom of each rep, missed targets) and only these are sent.</p>
    <div class="kf-grid">${frames.map((f) => `<figure><img src="${f.img}" alt="Frame at ${esc(f.label)}" /><figcaption><strong>${esc(f.label)}</strong> ${esc(f.why)}</figcaption></figure>`).join("")}</div>
  </details>`;
}

function feedbackView(ex, a) {
  const cues = a.cues.length ? a.cues : ex.cues;
  const last = session.index === session.ids.length - 1;
  return `
    <div class="feedback">
      <div>${feedbackBody(a, ex, session.frames)}</div>
      <aside class="panel">
        <h3>Correct form</h3>
        <div class="video-box">${refVideo(ex.video)}</div>
        <div class="cues">${cues.map((c) => `<span class="cue">${esc(c)}</span>`).join("")}</div>
      </aside>
    </div>
    <div class="actions end">
      <button class="btn" id="rerecord">↺ Try this exercise again</button>
      <button class="btn primary big" id="next">${last ? "Finish session ✓" : "Next exercise →"}</button>
    </div>`;
}

function wireSession(user, ex) {
  const s = session;
  const stillHere = (phase) => session === s && session.phase === phase;

  on("#skip", "click", () => advance(user, { exerciseId: ex.id, status: "skipped" }));
  on("#rerecord", "click", () =>
    setPhase(user, "setup", { clip: null, analysis: null, message: null, measurements: null, measureFailed: false, needsMeasure: false, frames: [] })
  );

  on("#voice", "change", (e) => voice.setVoiceEnabled(e.target.checked));
  on("#model", "change", (e) => {
    ai.setModel(e.target.value);
    viewSession(user);
  });

  if (s.phase === "setup") {
    const live = $("#live");
    const recordBtn = $("#record");
    recorder
      .open()
      .then(() => {
        if (!stillHere("setup")) return;
        recorder.attach(live);
        recordBtn.disabled = false;
        startLivePose(s, ex, live, () => stillHere("setup"));
      })
      .catch((err) => {
        if (!stillHere("setup")) return;
        const box = $("#cam-error");
        box.hidden = false;
        const denied = err?.name === "NotAllowedError";
        box.innerHTML = `<div><h3>Camera unavailable</h3><p>${esc(denied ? "Camera permission was blocked. Allow camera access in the address bar, then reload." : err?.message || "No camera found.")}</p><p class="small">You can still upload a video instead.</p></div>`;
      });

    on(recordBtn, "click", async () => {
      $$(".side button, .side .file-btn").forEach((b) => (b.disabled = true, b.style.pointerEvents = "none"));
      const overlay = $("#overlay");
      overlay.hidden = false;
      await countdown(COUNTDOWN_SECONDS, (n) => {
        overlay.textContent = n;
        beep(660, 120);
      });
      if (!stillHere("setup")) return;
      overlay.hidden = true;
      $("#rec").hidden = false;
      beep(990, 350);
      try {
        s.poseTracker?.reset();
        s.liveCoach = s.poseTracker ? new voice.LiveCoach(ex, s.poseTracker) : null;
        voice.say("Go", { interrupt: true });
        s.frames = [];
        s.lastShot = -1;
        s.recordStart = performance.now();
        s.poseRecording = true;
        const blob = await recorder.record(RECORD_SECONDS, (left) => {
          const t = $("#rec-time");
          if (t) t.textContent = Math.max(0, left);
        });
        s.poseRecording = false;
        voice.say("Done", { interrupt: true });
        s.liveCues = s.liveCoach?.given || [];
        s.measurements = pose.poseReady() && s.poseTracker ? s.poseTracker.summary() : null;
        s.needsMeasure = false;
        if (!stillHere("setup")) return;
        beep(990, 350);
        if (!blob.size) throw new Error("the clip came out empty. Make sure the camera preview is showing, then try again.");
        setClip(blob);
        setPhase(user, "review");
      } catch (err) {
        if (stillHere("setup")) setPhase(user, "error", { message: `Recording failed: ${err.message}` });
      }
    });

    on("#upload", "change", (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      if (!file.type.startsWith("video/")) return alert("Please choose a video file.");
      if (file.size > 200 * 1024 * 1024) return alert("That video is too large (max 200 MB). Trim it to about 15 seconds and try again.");
      setClip(file);
      setPhase(user, "review", { measurements: null, measureFailed: false, needsMeasure: true, frames: [] });
    });
  }

  if (s.phase === "review") {
    const clip = $("#clip");
    const canvas = $("#clip-canvas");
    // Skeleton over the replay (paused while the upload is being measured).
    const loop = () => {
      if (!stillHere("review") || !document.body.contains(clip)) return;
      if (pose.poseReady() && !s.measuring) pose.drawPose(canvas, clip, pose.detect(clip), { fit: "contain" });
      requestAnimationFrame(loop);
    };
    pose.loadPose().then(loop).catch(() => {});

    // Uploaded clips are measured frame by frame (recorded clips were measured live).
    if (s.needsMeasure) {
      s.needsMeasure = false;
      s.measuring = pose
        .analyzeVideoUrl(
          s.clip.url,
          ex,
          (p) => {
            const el = $("#measure-status");
            if (el && stillHere("review")) el.textContent = `📐 Measuring your form with MediaPipe… ${Math.round(p * 100)}%`;
          },
          (t, video, lm) => {
            // Keep a snapshot every half second for the "What to fix" section.
            if (Math.abs(t * 2 - Math.round(t * 2)) < 1e-6) s.frames.push({ t, img: pose.snapshot(video, ex, lm), values: frameValues(lm, ex, video) });
          }
        )
        .then((m) => {
          s.measurements = m;
          s.measureFailed = !m;
        })
        .catch(() => (s.measureFailed = true))
        .finally(() => {
          s.measuring = null;
          const el = $("#measure-status");
          if (el && stillHere("review")) el.textContent = measureStatusText();
        });
      const el = $("#measure-status");
      if (el) el.textContent = measureStatusText();
    }
  }

  const analyze = async () => {
    setPhase(user, "analyzing");
    try {
      if (s.measuring) await s.measuring; // include MediaPipe numbers if an upload is still being measured
      const result = await ai.analyzeClip(ex, s.measurements, s.frames);
      if (session !== s) return;
      if (!result.visible) setPhase(user, "invisible", { message: result.visibilityIssue || "Spotter couldn't see your whole body. Move back and try again." });
      else if (!result.exerciseMatches) setPhase(user, "invisible", { message: `That doesn't look like ${ex.name}. ${result.visibilityIssue || "Check you picked the right exercise and record again."}` });
      else setPhase(user, "feedback", { analysis: { ...result, measurements: s.measurements, liveCues: s.liveCues || [] } });
    } catch (err) {
      if (session === s) setPhase(user, "error", { message: err.message });
    }
  };
  on("#analyze", "click", analyze);
  on("#retry", "click", () => (s.clip ? analyze() : setPhase(user, "setup")));
  $$(".issue-shot").forEach((btn) =>
    btn.addEventListener("click", () =>
      modal(`
        <h2 style="font-size:1.15rem">${esc(btn.dataset.caption)}</h2>
        <img class="shot-large" src="${btn.querySelector("img").src}" alt="" />
        <p class="fix" style="margin:12px 0 0">Fix: ${esc(btn.dataset.fix)}</p>
        <p class="muted small" style="margin:6px 0 0">Frame from your clip with MediaPipe pose tracking. Not saved after the session.</p>
        <div class="actions"><button class="btn primary" data-close>Close</button></div>`)
    )
  );

  on("#use-sample", "click", () => setPhase(user, "feedback", { analysis: { ...ai.sampleAnalysis(ex), measurements: s.measurements, liveCues: s.liveCues || [] } }));

  on("#next", "click", () => {
    const a = s.analysis;
    advance(user, {
      exerciseId: ex.id,
      status: "done",
      score: a.score,
      repsObserved: a.repsObserved,
      good: a.good,
      issues: a.issues,
      cues: a.cues.length ? a.cues : ex.cues,
      mode: a.mode,
      model: a.meta?.label || null,
      measurements: a.measurements || null,
    });
  });
}

/** Live skeleton, framing check, angle readouts, and rep counter on the webcam preview. */
function startLivePose(s, ex, video, isActive) {
  const canvas = $("#pose-canvas");
  const pill = $("#frame-pill");
  const hud = $("#pose-hud");
  s.poseTracker = new pose.PoseTracker(ex);
  if (pill) pill.textContent = "Loading pose tracking…";

  const tick = () => {
    if (!isActive() || !document.body.contains(video)) return;
    // Snapshot every half second while recording (for the "What to fix" section).
    const shootNow = () => {
      if (!s.poseRecording) return false;
      const t = (performance.now() - s.recordStart) / 1000;
      if (t - s.lastShot < 0.5) return false;
      s.lastShot = t;
      return t;
    };
    if (!pose.poseReady()) {
      const t = shootNow();
      if (t !== false) s.frames.push({ t, img: pose.snapshot(video, ex, null) });
    }
    if (pose.poseReady()) {
      const lm = pose.detect(video);
      const w = video.videoWidth;
      const h = video.videoHeight;
      let info;
      if (s.poseRecording) {
        info = s.poseTracker.add(lm, w, h);
        s.liveCoach?.update(info.values);
        const t = shootNow();
        if (t !== false) s.frames.push({ t, img: pose.snapshot(video, ex, lm), values: info.values });
      } else {
        const frame = pose.framing(lm);
        info = { ...(frame.ok ? pose.computeMetrics(lm, ex, w, h) : { values: {}, anchors: {} }), frame };
      }

      pill.textContent = `${info.frame.ok ? "✓" : "⚠"} ${info.frame.msg}`;
      pill.className = `frame-pill ${info.frame.ok ? "ok" : "warn"}`;

      const labels = {};
      for (const spec of ex.pose?.metrics || []) {
        labels[spec.key] = { value: info.values[spec.key], anchor: info.anchors[spec.key] };
      }
      pose.drawPose(canvas, video, lm, { fit: "cover", mirror: true, labels, ok: info.frame.ok });

      const rows = (ex.pose?.metrics || [])
        .filter((spec) => info.values[spec.key] != null)
        .map((spec) => `<div><span>${esc(spec.label)}</span><strong>${info.values[spec.key]}°</strong></div>`);
      const reps = s.poseRecording && ex.pose?.rep && !ex.hold ? `<div class="hud-reps"><strong>${s.poseTracker.reps}</strong> reps</div>` : "";
      hud.innerHTML = reps + rows.join("");
      hud.hidden = !reps && !rows.length;
    }
    requestAnimationFrame(tick);
  };

  pose
    .loadPose()
    .then(() => requestAnimationFrame(tick))
    .catch(() => {
      if (pill) {
        pill.textContent = "Pose tracking unavailable (check the internet connection)";
        pill.className = "frame-pill warn";
      }
      requestAnimationFrame(tick); // still take plain snapshots for "What to fix"
    });
}

/** Joint angles for one frame (only when the whole body is in frame). */
function frameValues(lm, ex, video) {
  if (!lm || !pose.framing(lm).ok) return {};
  return pose.computeMetrics(lm, ex, video.videoWidth, video.videoHeight).values;
}

function advance(user, result) {
  session.results.push(result);
  session.index += 1;
  Object.assign(session, {
    clip: null, analysis: null, message: null, phase: "setup",
    measurements: null, measureFailed: false, needsMeasure: false, poseRecording: false, frames: [], liveCues: [],
  });
  if (session.index >= session.ids.length) finishSession(user);
  else viewSession(user);
}

async function finishSession(user) {
  recorder.close();
  session.phase = "finishing";
  viewSession(user);

  const record = { id: `s${Date.now()}`, userId: user.id, date: new Date().toISOString(), exercises: session.results };
  store.saveSession(user.id, record);

  // G3: refresh the "focus next time" summary for each exercise done today.
  const done = record.exercises.filter((r) => r.status === "done");
  await Promise.all(
    done.map(async (r) => {
      const ex = getExercise(r.exerciseId);
      const history = store.getExerciseHistory(user.id, r.exerciseId);
      const summary = await ai.summarizeHistory(ex, history).catch(() => ai.localSummary(history));
      store.setSummary(user.id, r.exerciseId, summary);
    })
  );

  discardSession();
  go(`summary/${record.id}`);
}

// ---- session summary (F3) -----------------------------------------------

function viewSummary(user, id) {
  const s = store.getSession(user.id, id);
  if (!s) return go("history");
  const sums = store.getSummaries(user.id);
  const doneCount = s.exercises.filter((e) => e.status === "done").length;
  render(user, `
    <section>
      <span class="eyebrow">Session complete · ${fmtDate(s.date)}</span>
      <h1>${doneCount ? `Nice work, ${esc(user.name)}!` : "Session ended"}</h1>
      <p class="muted">${doneCount} of ${s.exercises.length} exercise${s.exercises.length === 1 ? "" : "s"} completed.</p>
      <div class="list">
        ${s.exercises.map((r) => {
          const ex = getExercise(r.exerciseId);
          if (r.status !== "done") {
            return `<div class="sum-row"><span class="pill skip">–</span><div class="grow"><strong>${esc(ex?.name)}</strong><p class="muted">Skipped</p></div></div>`;
          }
          const tip = r.issues[0]?.fix || "Great form. Keep it up!";
          const focus = sums[r.exerciseId]?.focusNextTime;
          return `<div class="sum-row">
            <span class="pill ${scoreClass(r.score)}">${r.score}</span>
            <div class="grow">
              <strong>${esc(ex?.name)}</strong>
              <p>${esc(tip)}</p>
              ${focus && focus !== tip ? `<p class="muted small"><strong>Next time:</strong> ${esc(focus)}</p>` : ""}
            </div>
          </div>`;
        }).join("")}
      </div>
      <p class="privacy">🔒 Your videos never left your device and were discarded. Only the text feedback was saved.</p>
      <div class="actions"><a class="btn" href="#home">Home</a><a class="btn primary" href="#history">View History</a></div>
    </section>`);
}

// ---- history (G1-G3) ----------------------------------------------------

function viewHistory(user) {
  const sessions = store.getSessions(user.id).slice().sort((a, b) => b.date.localeCompare(a.date));
  const sums = store.getSummaries(user.id);
  const cards = EXERCISES.filter((ex) => sums[ex.id]?.focusNextTime).map((ex) => {
    const s = sums[ex.id];
    return `<article class="sum-card">
      <div class="row"><h3 style="margin:0">${esc(ex.name)}</h3><span class="trend ${esc(s.trend)}">${trendLabel[s.trend] || ""}</span></div>
      <p><span class="tip-label">Focus next time</span>${esc(s.focusNextTime)}</p>
      ${s.recurring?.length ? `<p class="small"><strong>Still working on:</strong> ${s.recurring.map(esc).join(", ")}</p>` : ""}
      ${s.fixed?.length ? `<p class="small" style="color:var(--good)"><strong>Fixed ✓</strong> ${s.fixed.map(esc).join(", ")}</p>` : ""}
    </article>`;
  });

  render(user, `
    <section>
      <span class="eyebrow">History</span>
      <h1>Your progress</h1>
      ${progressCharts(user)}
      ${cards.length ? `<h2 style="margin-top:22px">Coach notes by exercise</h2><div class="cards">${cards.join("")}</div>` : ""}
      <h2>Past sessions</h2>
      ${sessions.length
        ? `<div class="list">${sessions.map((s) => `
            <a class="session-row" href="#history/${esc(s.id)}">
              <div><strong>${fmtDate(s.date)}</strong><div class="muted small">${s.exercises.map((e) => esc(getExercise(e.exerciseId)?.name)).join(" · ")}</div></div>
              <div class="scores">${s.exercises.map((e) => (e.status === "done" ? `<span class="pill ${scoreClass(e.score)}">${e.score}</span>` : `<span class="pill skip">–</span>`)).join("")}</div>
            </a>`).join("")}</div>`
        : `<div class="empty panel"><p>No sessions yet.</p><a class="btn primary" href="#home">Start your first session</a></div>`}
    </section>`);
}

function viewSessionDetail(user, id) {
  const s = store.getSession(user.id, id);
  if (!s) return go("history");
  render(user, `
    <section>
      <a href="#history" class="small">← Back to history</a>
      <span class="eyebrow" style="display:block;margin-top:12px">Session · ${fmtDate(s.date)}</span>
      <h1>Session details</h1>
      ${s.exercises.map((r) => {
        const ex = getExercise(r.exerciseId);
        if (r.status !== "done") return `<h2 style="margin-top:28px">${esc(ex?.name)} <span class="pill skip">Skipped</span></h2>`;
        return `<h2 style="margin-top:28px">${esc(ex?.name)}</h2>
          ${feedbackBody({ ...r, good: r.good || [], issues: r.issues || [] }, ex)}
          <div class="cues">${(r.cues || []).map((c) => `<span class="cue">${esc(c)}</span>`).join("")}</div>`;
      }).join("")}
    </section>`);
}

// ---- progress chart (history) ---------------------------------------------
// One small chart per exercise (small multiples, one series each, so no legend is needed).
// Scores are 1-10 on a fixed 0-10 axis so charts compare at a glance. Hover a point for details.

function progressCharts(user) {
  const series = EXERCISES.map((ex) => ({ ex, pts: store.getExerciseHistory(user.id, ex.id) })).filter((s) => s.pts.length);
  if (!series.length) return "";
  return `<h2 style="margin-top:22px">Form score over time</h2>
    <div class="charts">${series.map(({ ex, pts }) => scoreChart(ex, pts)).join("")}</div>`;
}

function scoreChart(ex, pts) {
  const W = 300, H = 150, L = 28, R = 12, T = 14, B = 26;
  const x = (i) => (pts.length === 1 ? L + (W - L - R) / 2 : L + (i * (W - L - R)) / (pts.length - 1));
  const y = (v) => T + ((10 - v) * (H - T - B)) / 10;
  const grid = [0, 5, 10].map((v) => `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" class="grid" /><text x="${L - 6}" y="${y(v) + 4}" class="axis" text-anchor="end">${v}</text>`).join("");
  const line = pts.length > 1 ? `<polyline points="${pts.map((p, i) => `${x(i)},${y(p.score)}`).join(" ")}" class="line" />` : "";
  const dots = pts
    .map((p, i) => `<g class="pt" tabindex="0"><circle cx="${x(i)}" cy="${y(p.score)}" r="12" class="hit" /><circle cx="${x(i)}" cy="${y(p.score)}" r="4.5" class="dot" />
      <title>${esc(fmtDate(p.date))}: ${p.score}/10${p.issues?.length ? ` · ${p.issues.map((i) => i.problem).join("; ")}` : " · no issues"}</title></g>`)
    .join("");
  const first = pts[0], last = pts[pts.length - 1];
  const labels = `<text x="${x(0)}" y="${H - 8}" class="axis" text-anchor="${pts.length === 1 ? "middle" : "start"}">${esc(fmtDate(first.date))}</text>` +
    (pts.length > 1 ? `<text x="${x(pts.length - 1)}" y="${H - 8}" class="axis" text-anchor="end">${esc(fmtDate(last.date))}</text>` : "") +
    `<text x="${x(pts.length - 1) + (pts.length > 1 ? -2 : 8)}" y="${y(last.score) - 10}" class="val" text-anchor="${pts.length > 1 ? "end" : "start"}">${last.score}</text>`;
  const delta = pts.length > 1 ? last.score - first.score : null;
  return `<figure class="chart-card">
    <figcaption><strong>${esc(ex.name)}</strong> <span class="muted small">${pts.length} session${pts.length === 1 ? "" : "s"}${delta != null ? ` · ${delta > 0 ? "+" : ""}${delta} since first` : ""}</span></figcaption>
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(ex.name)} scores: ${pts.map((p) => p.score).join(", ")}">${grid}${line}${dots}${labels}</svg>
  </figure>`;
}

// ---- coach chat (RAG) -------------------------------------------------------

let coachMessages = [];

/** Minimal, safe markdown: escape first, then bold, headings and bullet lists. */
function md(text) {
  const lines = esc(text).split(/\n/);
  let html = "", inList = false;
  for (const raw of lines) {
    const line = raw.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
    const li = line.match(/^\s*(?:[-*•]|\d+\.)\s+(.*)/);
    if (li) {
      if (!inList) (html += "<ul>"), (inList = true);
      html += `<li>${li[1]}</li>`;
      continue;
    }
    if (inList) (html += "</ul>"), (inList = false);
    const h = line.match(/^#{1,4}\s+(.*)/);
    if (h) html += `<h4>${h[1]}</h4>`;
    else if (line.trim()) html += `<p>${line}</p>`;
  }
  return html + (inList ? "</ul>" : "");
}

function coachHistory(user) {
  return store
    .getSessions(user.id)
    .slice()
    .sort((a, b) => a.date.localeCompare(b.date))
    .flatMap((s) => s.exercises.filter((e) => e.status === "done").map((e) => ({
      date: s.date,
      exercise: getExercise(e.exerciseId)?.name || e.exerciseId,
      score: e.score,
      issues: (e.issues || []).map((i) => i.problem),
    })));
}

function viewCoach(user) {
  if (coachMessages.user !== user.id) (coachMessages = []), (coachMessages.user = user.id);
  const suggestions = ["What should I focus on next session?", "Make me a beginner plan for next week", "Why do my knees cave in on squats?", "How do I know when to add weight?"];
  render(user, `
    <section class="coach">
      <span class="eyebrow">Coach</span>
      <h1>Ask your coach</h1>
      <p class="muted">Answers come from Spotter's exercise guide and your own session history. ${ai.keyReady() ? `Model: ${esc(ai.modelLabel(ai.currentModel()))}.` : ""}</p>
      ${demoBanner()}
      <div class="chat" id="chat">
        ${coachMessages.length ? "" : `<div class="chat-empty"><p class="muted">Try one of these:</p><div class="chips">${suggestions.map((q) => `<button class="chip" data-q="${esc(q)}">${esc(q)}</button>`).join("")}</div></div>`}
        ${coachMessages.map((m) => `<div class="msg ${m.role}">${m.role === "user" ? esc(m.content) : md(m.content)}${m.sources?.length ? `<p class="sources">Sources: ${m.sources.map((s) => `<span class="tag">${esc(s.title)}</span>`).join(" ")}</p>` : ""}</div>`).join("")}
        ${coachMessages.pending ? `<div class="msg assistant"><div class="typing"><span></span><span></span><span></span></div></div>` : ""}
      </div>
      <form class="chat-input" id="ask">
        <input id="q" placeholder="Ask about your form, a plan, or an exercise…" autocomplete="off" maxlength="500" ${coachMessages.pending ? "disabled" : ""} />
        <button class="btn primary" ${coachMessages.pending ? "disabled" : ""}>Send</button>
      </form>
      <p class="muted small">Not medical advice. Stop if anything hurts.</p>
    </section>`);
  const chat = $("#chat");
  chat.scrollTop = chat.scrollHeight;
  const ask = async (q) => {
    if (!q.trim() || coachMessages.pending) return;
    coachMessages.push({ role: "user", content: q.trim() });
    coachMessages.pending = true;
    viewCoach(user);
    try {
      const r = await ai.askCoach(coachMessages.map(({ role, content }) => ({ role, content })), coachHistory(user));
      coachMessages.push({ role: "assistant", content: r.answer, sources: r.sources });
    } catch (e) {
      coachMessages.push({ role: "assistant", content: `Sorry, I couldn't answer that: ${e.message}` });
    }
    coachMessages.pending = false;
    if (location.hash === "#coach") viewCoach(user);
  };
  $$("[data-q]").forEach((b) => b.addEventListener("click", () => ask(b.dataset.q)));
  on("#ask", "submit", (e) => {
    e.preventDefault();
    ask($("#q").value);
  });
  $("#q")?.focus();
}

// ---- boot ---------------------------------------------------------------

async function boot() {
  store.ensureSeed();
  store.setSyncErrorHandler(toast);
  const health = await ai.init();
  try {
    await auth.init(health.supabase);
  } catch (e) {
    console.error("Sign-in is unavailable:", e);
  }
  auth.onAuthChange(route);
  window.addEventListener("hashchange", route);
  window.spotter = { resetDemoData: () => (store.resetDemoData(), route()) }; // console helper for demo prep
  route();
}

boot();
