// Key-frame selection: instead of uploading the whole video, Spotter sends a handful of the
// most informative stills. MediaPipe has already measured every frame, so we can pick:
//   1. the deepest point of each rep (where most faults show up),
//   2. the worst frame for every measured target that was missed,
//   3. evenly spaced frames to fill the rest (start / middle / end of the set).
// Each frame keeps a short reason ("why") that is passed to the model.

export const MAX_KEY_FRAMES = 6;
const MIN_GAP_S = 0.9; // don't send two near-identical frames

export const fmtT = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

/**
 * frames: [{ t: seconds, img: dataURL, values?: { metricKey: degrees } }]
 * Returns up to MAX_KEY_FRAMES frames: [{ t, img, label: "m:ss", why }], in time order.
 */
export function selectKeyFrames(frames, measurements, ex, max = MAX_KEY_FRAMES) {
  const usable = (frames || []).filter((f) => f?.img);
  if (!usable.length) return [];
  const picked = [];
  const farEnough = (f) => picked.every((p) => Math.abs(p.t - f.t) >= MIN_GAP_S);
  const add = (f, why) => {
    if (picked.length < max && f && farEnough(f)) picked.push({ ...f, why });
  };
  const measured = usable.filter((f) => f.values && Object.keys(f.values).length);

  // 1. Deepest point of each rep: local extremes of the rep metric.
  const rep = ex.pose?.rep;
  if (rep && measured.length) {
    const lower = rep.work === "<";
    const candidates = measured
      .filter((f) => f.values[rep.metric] != null)
      .filter((f) => (lower ? f.values[rep.metric] < rep.workAt : f.values[rep.metric] > rep.workAt))
      .sort((a, b) => (lower ? a.values[rep.metric] - b.values[rep.metric] : b.values[rep.metric] - a.values[rep.metric]));
    const label = ex.pose.metrics.find((m) => m.key === rep.metric)?.label || rep.metric;
    for (const f of candidates.slice(0, 12)) {
      if (picked.length >= Math.ceil(max / 2)) break;
      add(f, `rep extreme, ${label.toLowerCase()} ${f.values[rep.metric]}°`);
    }
  }

  // 2. Worst frame for each missed target.
  for (const m of measurements?.metrics || []) {
    if (m.met !== false || !m.target) continue;
    const withVal = measured.filter((f) => f.values[m.key] != null);
    if (!withVal.length) continue;
    const sorted = withVal.slice().sort((a, b) => a.values[m.key] - b.values[m.key]);
    // "min"/"max" targets: the frame that produced that stat. "avg" targets: the frame furthest
    // on the wrong side (largest value if the target wants small values, smallest otherwise).
    const last = sorted[sorted.length - 1];
    const f = m.target.stat === "min" ? sorted[0] : m.target.stat === "max" ? last : m.target.op === "<=" ? last : sorted[0];
    add(f, `${m.label.toLowerCase()} ${f.values[m.key]}° misses target (${m.target.text})`);
  }

  // 3. Fill with evenly spaced frames.
  const slots = max - picked.length;
  for (let i = 0; i < slots; i++) {
    const idx = Math.round(((i + 0.5) / slots) * (usable.length - 1));
    const f = usable[idx];
    add(f, i === 0 ? "early in the set" : i === slots - 1 ? "late in the set" : "mid-set");
  }
  // If gaps blocked some fills, take any remaining frames that are far enough apart.
  for (const f of usable) if (picked.length < max) add(f, "mid-set");

  return picked.sort((a, b) => a.t - b.t).map((f) => ({ t: f.t, img: f.img, label: fmtT(f.t), why: f.why, values: f.values }));
}
