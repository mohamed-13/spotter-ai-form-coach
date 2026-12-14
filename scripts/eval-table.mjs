// Writes the eval results table into README.md between the EVAL_TABLE markers.
// Usage: node scripts/eval-table.mjs [evals/results/latest.json] [evals/results/baseline.json]

import fs from "node:fs";

const [latestPath = "evals/results/latest.json", baselinePath = "evals/results/baseline.json"] = process.argv.slice(2);
const latest = JSON.parse(fs.readFileSync(latestPath, "utf8"));
const baseline = fs.existsSync(baselinePath) ? JSON.parse(fs.readFileSync(baselinePath, "utf8")) : null;

// Model names only (no provider); GPT-5.4 mini appears twice, see the footnote.
const name = (m) => m.label.replace(/ \((TAMU AI|OpenAI)\)$/, "");
const f = (v, d = 0, suf = "") => (v == null ? "–" : `${(+v).toFixed(d)}${suf}`);
const table = (r) =>
  [
    "| Model | Overall | Valid JSON | Good form ≥ 7 | False faults / good clip | Wrong exercise caught | No person / bad framing caught | p50 latency | Tokens | Cost / analysis |",
    "|---|---|---|---|---|---|---|---|---|---|",
    ...r.models
      .slice()
      .sort((a, b) => b.overallPassPct - a.overallPassPct)
      .map((m) => `| ${name(m)} | **${f(m.overallPassPct, 0, "%")}** | ${f(m.validPct, 0, "%")} | ${f(m.goodFormPassPct, 0, "%")} | ${f(m.falseFaultsPerGoodClip, 2)} | ${f(m.mismatchCaughtPct, 0, "%")} | ${f(m.emptyCaughtPct, 0, "%")} | ${f(m.p50LatencyMs / 1000, 1, " s")} | ${m.avgTokens.toLocaleString("en-US")} | ${m.avgCostUsd ? "$" + m.avgCostUsd.toFixed(4) : "free"} |`),
  ].join("\n");

let md = `**${latest.cases} cases × ${latest.models.length} models**, prompt \`${latest.promptVersion}\`, run ${latest.date.slice(0, 10)}:\n\n${table(latest)}\n`;
if (baseline) {
  const delta = latest.models
    .map((m) => {
      const b = baseline.models.find((x) => x.id === m.id);
      return b ? `${name(m)} ${f(b.mismatchCaughtPct, 0, "%")} → ${f(m.mismatchCaughtPct, 0, "%")}` : null;
    })
    .filter(Boolean)
    .join(" · ");
  md += `\n**What the evals changed.** The first run (\`${baseline.promptVersion}\`) found two failure modes: models scored a squat video as a "bad push-up" instead of flagging the wrong exercise, and with the legs cropped out of frame they still reported leg faults they couldn't see. \`${latest.promptVersion}\` (1) makes the model name what it sees (\`observedExercise\`) before judging form, (2) tells it never to guess about hidden joints, and (3) adds a deterministic framing guard: if MediaPipe tracked the full body in under 25% of frames, Spotter asks you to re-frame instead of calling the model. Wrong exercise caught: ${delta}.\n\nCaveats, honestly: in \`${latest.promptVersion}\` the no-person and bad-framing cases are mostly caught by the framing guard before any model is called, so that column measures the *system*; the baseline shows how the models do on their own. False faults on good-form clips went up slightly for the GPT models, a trade-off to watch. Each category has 7-15 cases, so treat differences of one or two cases as noise.\n\n`;
  md += `<details><summary>Baseline run (${baseline.promptVersion})</summary>\n\n${table(baseline)}\n</details>\n`;
}
md += `\nGPT-5.4 mini is listed twice: the same model served through two different API endpoints, evaluated independently. "Free" rows ran on an endpoint with no per-token cost; paid rows use OpenAI list prices. Fault recall needs labeled fault clips, which the dataset doesn't have yet (see Limitations).\n`;

const readme = fs.readFileSync("README.md", "utf8");
const start = "<!-- EVAL_TABLE -->";
const end = "<!-- /EVAL_TABLE -->";
const block = `${start}\n${md}${end}`;
const next = readme.includes(end) ? readme.replace(new RegExp(`${start}[\\s\\S]*?${end}`), block) : readme.replace(start, block);
fs.writeFileSync("README.md", next);
console.log(md);
