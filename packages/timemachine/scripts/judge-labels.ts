// Judge validation (D5): a human labels forecast/real pairs blind, then we measure agreement with the judge.
//
//   node packages/timemachine/scripts/judge-labels.ts sample --out <dir> [--n 30] [--seed 1] <cassette dir>...
//   node packages/timemachine/scripts/judge-labels.ts agree --out <dir>
//
// `sample` takes judge calls made with the current JUDGE_SYSTEM from the cassettes, dedupes them, and draws a
// sample stratified by the judge's tier. It writes labels.md (no judge tiers in it; fill in each "Label:" line
// with strong, related or rejected) and key.json (the judge's tiers; do not open it before labelling).
// `agree` reads both and prints raw agreement, Cohen's kappa, strong-vs-not agreement and the confusion table.

import { existsSync, readdirSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { extractJSON, JUDGE_SYSTEM, type Tier } from "../src/index.ts";

const TIERS: Tier[] = ["strong", "related", "rejected"];
const { values: v, positionals } = parseArgs({
  allowPositionals: true,
  options: { out: { type: "string" }, n: { type: "string", default: "30" }, seed: { type: "string", default: "1" } },
});
const [cmd, ...dirs] = positionals;
if (!v.out || (cmd !== "sample" && cmd !== "agree") || (cmd === "sample" && dirs.length === 0)) {
  console.error("usage: judge-labels.ts sample --out <dir> [--n 30] [--seed 1] <cassette dir>... | agree --out <dir>");
  process.exit(2);
}
const OUT = resolve(v.out);

function rng(seed: number) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

interface Pair { id: string; prompt: string; tier: Tier }

if (cmd === "sample") {
  const seen = new Map<string, Pair>();
  for (const d of dirs) {
    for (const f of readdirSync(resolve(d))) {
      if (!f.endsWith(".json")) continue;
      const e = JSON.parse(readFileSync(join(resolve(d), f), "utf8"));
      if (e.request?.system !== JUDGE_SYSTEM || seen.has(e.request.prompt)) continue;
      const j = extractJSON(e.response.text) as { tier?: string } | undefined;
      const tier = (TIERS as string[]).includes(j?.tier ?? "") ? (j!.tier as Tier) : "rejected";
      seen.set(e.request.prompt, { id: "", prompt: e.request.prompt, tier });
    }
  }
  const pool = [...seen.values()].sort((a, b) => (a.prompt < b.prompt ? -1 : 1));
  const rand = rng(Number(v.seed));
  const n = Math.min(Number(v.n), pool.length);
  const byTier = TIERS.map((t) => pool.filter((p) => p.tier === t).map((p) => ({ p, r: rand() })).sort((a, b) => a.r - b.r).map((x) => x.p));
  // Stratify: an equal share per tier where possible, the rest filled from the larger tiers.
  const picked: Pair[] = [];
  for (let round = 0; picked.length < n; round++) {
    let added = false;
    for (const list of byTier) if (picked.length < n && list[round]) { picked.push(list[round]!); added = true; }
    if (!added) break;
  }
  const order = picked.map((p) => ({ p, r: rand() })).sort((a, b) => a.r - b.r).map((x, i) => ({ ...x.p, id: `P${String(i + 1).padStart(2, "0")}` }));
  mkdirSync(OUT, { recursive: true });
  if (existsSync(join(OUT, "labels.md"))) throw new Error(`${join(OUT, "labels.md")} exists; it may hold labels`);
  const md = [
    "# Judge validation: label each pair blind",
    "",
    "For each pair, does the forecast anticipate the real change? Fill in each `Label:` line with one word:",
    "- strong: the same change intent (wording, API syntax and small details do not matter)",
    "- related: the same feature, but a different intent or a clearly smaller part",
    "- rejected: different work",
    "",
    ...order.flatMap((p) => [`---`, ``, `## Pair ${p.id}`, ``, p.prompt.trim(), ``, `Label: `, ``]),
  ].join("\n");
  writeFileSync(join(OUT, "labels.md"), md);
  writeFileSync(join(OUT, "key.json"), JSON.stringify(Object.fromEntries(order.map((p) => [p.id, p.tier])), null, 1) + "\n");
  const counts = TIERS.map((t) => `${t} ${order.filter((p) => p.tier === t).length}`).join(", ");
  console.log(`${pool.length} distinct pairs; sampled ${order.length} (judge: ${counts}) into ${OUT}`);
} else {
  const key = JSON.parse(readFileSync(join(OUT, "key.json"), "utf8")) as Record<string, Tier>;
  const md = readFileSync(join(OUT, "labels.md"), "utf8");
  const human: Record<string, Tier> = {};
  for (const block of md.split(/^## Pair /m).slice(1)) {
    const id = block.split("\n")[0]!.trim();
    const m = /^Label:\s*(strong|related|rejected)\b/im.exec(block);
    if (m) human[id] = m[1]!.toLowerCase() as Tier;
  }
  const ids = Object.keys(key).filter((id) => human[id]);
  const missing = Object.keys(key).filter((id) => !human[id]);
  if (ids.length === 0) {
    console.error("no labels yet");
    process.exit(1);
  }
  const n = ids.length;
  const agree = ids.filter((id) => human[id] === key[id]).length;
  const pe = TIERS.reduce((s, t) => s + (ids.filter((id) => human[id] === t).length / n) * (ids.filter((id) => key[id] === t).length / n), 0);
  const po = agree / n;
  const kappa = pe === 1 ? 1 : (po - pe) / (1 - pe);
  const strongAgree = ids.filter((id) => (human[id] === "strong") === (key[id] === "strong")).length;
  console.log(`labelled ${n} of ${Object.keys(key).length}${missing.length ? ` (missing ${missing.join(", ")})` : ""}`);
  console.log(`three-tier agreement ${(po * 100).toFixed(1)}% (SWE-Future: 83.1%), Cohen's kappa ${kappa.toFixed(2)}`);
  console.log(`strong vs not (what counts as a hit) ${((strongAgree / n) * 100).toFixed(1)}%`);
  console.log("confusion (rows human, columns judge):");
  console.log(`  ${"".padEnd(9)}${TIERS.map((t) => t.padStart(9)).join("")}`);
  for (const h of TIERS) console.log(`  ${h.padEnd(9)}${TIERS.map((j) => String(ids.filter((id) => human[id] === h && key[id] === j).length).padStart(9)).join("")}`);
  const off = ids.filter((id) => human[id] !== key[id]);
  if (off.length) console.log(`disagreements: ${off.map((id) => `${id} (you ${human[id]}, judge ${key[id]})`).join("; ")}`);
}
