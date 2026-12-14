// Live voice coach: spoken rep counts and form cues *during* the set, computed in the browser
// from MediaPipe angles. No AI call, so there is no latency and no cost.

const KEY = "spotter:voice";
const CUE_GAP_MS = 3500; // don't nag: at most one form cue every 3.5 s
const AVG_WINDOW = 24; // frames (~1 s) for "average" targets like a straight body line

export const voiceSupported = () => typeof window !== "undefined" && "speechSynthesis" in window;
export const voiceEnabled = () => voiceSupported() && localStorage.getItem(KEY) !== "off";
export const setVoiceEnabled = (on) => localStorage.setItem(KEY, on ? "on" : "off");

export function say(text, { interrupt = false } = {}) {
  if (!voiceEnabled() || !text) return;
  const synth = window.speechSynthesis;
  if (interrupt) synth.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.rate = 1.1;
  synth.speak(u);
}

export function stopVoice() {
  if (voiceSupported()) window.speechSynthesis.cancel();
}

const missed = (target, value) => (target.op === "<=" ? value > target.value : value < target.value);

/**
 * Watches a PoseTracker while recording. Call update(values) after each tracker.add().
 * - says the rep number when a rep completes
 * - after a rep, checks the rep metric's target on that rep's extreme ("Go deeper")
 * - for average targets (e.g. body line), checks a rolling 1 s window ("Hips up")
 * Returns the list of cues it gave (shown on the feedback screen).
 */
export class LiveCoach {
  constructor(ex, tracker) {
    this.ex = ex;
    this.tracker = tracker;
    this.lastReps = 0;
    this.lastCueAt = 0;
    this.windows = {};
    this.given = [];
  }

  cue(text, kind) {
    const now = performance.now();
    if (now - this.lastCueAt < CUE_GAP_MS) return;
    this.lastCueAt = now;
    this.given.push({ text, kind });
    say(text);
  }

  update(values) {
    const pose = this.ex.pose;
    if (!pose || !values) return;
    const reps = this.tracker.reps;
    if (reps > this.lastReps) {
      this.lastReps = reps;
      const extreme = this.tracker.counter.extremes.at(-1);
      const spec = pose.metrics.find((m) => m.key === pose.rep?.metric);
      const t = spec?.target;
      if (t?.say && (t.stat === "min" || t.stat === "max") && extreme != null && missed(t, extreme)) {
        this.cue(t.say, "rep");
      } else {
        say(String(reps)); // rep count, never throttled
      }
    }
    for (const spec of pose.metrics) {
      const t = spec.target;
      const v = values[spec.key];
      if (!t?.say || t.stat !== "avg" || v == null) continue;
      const w = (this.windows[spec.key] ||= []);
      w.push(v);
      if (w.length > AVG_WINDOW) w.shift();
      if (w.length === AVG_WINDOW) {
        const avg = w.reduce((a, b) => a + b, 0) / w.length;
        if (missed(t, avg)) this.cue(t.say, "hold");
      }
    }
  }
}
