// Matching forecasts to real changes (brief 5.4 step 5, D5): a cheap retrieval step picks candidate
// forecasts for each real change, then a judge grades each pair in SWE-Future's three tiers. Only "strong"
// counts as a hit; "related" is reported separately. Retrieval is lexical TF-IDF (what SWE-Future used);
// embeddings would need another provider (still open, D18).

import { extractJSON, type ForecastModel } from "./model.ts";

export type Tier = "strong" | "related" | "rejected";
const RANK: Record<Tier, number> = { strong: 2, related: 1, rejected: 0 };

export interface RealChange {
  id: string;
  subject: string;
  body: string;
  files: string[];
  family?: string;
  commits?: string[];
  date?: string;
}

export interface JudgeRequest {
  forecast: { id: string; title: string; story: string; acceptance: string[] };
  real: RealChange;
}
export interface Judge { judge(req: JudgeRequest): Promise<{ tier: Tier; costUsd: number }> }

const STOP = new Set("a an and are as at be by can for from i in is it its of on or so that the their then this to was when with as user given".split(" "));

export function tokens(text: string): string[] {
  return (text.toLowerCase().match(/[a-z0-9]+/g) ?? [])
    .filter((w) => !STOP.has(w) && !/^\d+$/.test(w))
    .map((w) => w.replace(/(ing|ed|es|s)$/, "") || w);
}

/** Cosine similarity of TF-IDF vectors; IDF over the given documents. */
export function rankBySimilarity(query: string, docs: string[]): number[] {
  const tdocs = docs.map(tokens);
  const df = new Map<string, number>();
  for (const d of tdocs) for (const w of new Set(d)) df.set(w, (df.get(w) ?? 0) + 1);
  const n = docs.length + 1;
  const vec = (ts: string[]) => {
    const tf = new Map<string, number>();
    for (const w of ts) tf.set(w, (tf.get(w) ?? 0) + 1);
    const v = new Map<string, number>();
    for (const [w, c] of tf) v.set(w, c * Math.log((n + 1) / ((df.get(w) ?? 0) + 1)) + 1e-9);
    return v;
  };
  const q = vec(tokens(query));
  const qn = Math.sqrt([...q.values()].reduce((s, x) => s + x * x, 0)) || 1;
  const scores = tdocs.map((d) => {
    const v = vec(d);
    let dot = 0;
    for (const [w, x] of q) dot += x * (v.get(w) ?? 0);
    const vn = Math.sqrt([...v.values()].reduce((s, x) => s + x * x, 0)) || 1;
    return dot / (qn * vn);
  });
  return scores.map((_, i) => i).sort((a, b) => scores[b]! - scores[a]! || a - b);
}

export interface MatchResult {
  realId: string;
  tier: Tier;
  forecastId: string | null;
  judged: { forecastId: string; tier: Tier }[];
  costUsd: number;
}

type Matchable = { id: string; title: string; story: string; acceptance: string[] };

export async function matchForecasts(forecasts: Matchable[], reals: RealChange[], judge: Judge, opts: { k?: number } = {}): Promise<MatchResult[]> {
  const k = opts.k ?? 5;
  const docs = forecasts.map((f) => [f.title, f.title, f.story, ...f.acceptance].join("\n"));
  const out: MatchResult[] = [];
  for (const real of reals) {
    const order = forecasts.length ? rankBySimilarity(`${real.subject}\n${real.subject}\n${real.body}`, docs).slice(0, k) : [];
    let best: { tier: Tier; id: string | null } = { tier: "rejected", id: null };
    const judged: { forecastId: string; tier: Tier }[] = [];
    let costUsd = 0;
    for (const i of order) {
      const f = forecasts[i]!;
      const r = await judge.judge({ forecast: { id: f.id, title: f.title, story: f.story, acceptance: f.acceptance }, real });
      costUsd += r.costUsd;
      judged.push({ forecastId: f.id, tier: r.tier });
      if (RANK[r.tier] > RANK[best.tier]) best = { tier: r.tier, id: f.id };
      if (best.tier === "strong") break;
    }
    out.push({ realId: real.id, tier: best.tier, forecastId: best.id, judged, costUsd });
  }
  return out;
}

export const JUDGE_SYSTEM = [
  "You compare a forecast software ticket with a real change that happened later, to decide whether the",
  "forecast anticipated that change. Judge intent and behavior, not the exact interface.",
  "Grade the pair in one of three tiers:",
  '- "strong": the same change intent. The forecast anticipates what the real change is for, including the part',
  "  that sets it apart from nearby work; a developer who had built the forecast would have built most of the",
  "  real change. Differences in wording, API syntax, parameter or field names, error codes and small details",
  "  do not matter, and neither do extras in the forecast.",
  '- "related": the same feature or user-facing capability, but a different intent, or the forecast covers only',
  "  a clearly smaller or different part of the real change. Sharing an entity, a field or a file is not enough.",
  '- "rejected": different work, even when it touches the same entity or field.',
  'Answer with JSON only: {"tier":"strong"|"related"|"rejected","why":"<one sentence>"}',
].join("\n");

export function judgePrompt(req: JudgeRequest): string {
  const f = req.forecast;
  return [
    "## Forecast ticket", `Title: ${f.title}`, `Story: ${f.story}`, ...f.acceptance.map((a) => `- ${a}`), "",
    "## Real change", `Subject: ${req.real.subject}`, req.real.body ? `Description:\n${req.real.body.slice(0, 4000)}` : "",
    req.real.files.length ? `Files: ${req.real.files.slice(0, 30).join(", ")}` : "",
  ].join("\n");
}

/** The LLM judge (validate it on human-labelled pairs before trusting it, D5). */
export function llmJudge(model: ForecastModel): Judge {
  return {
    async judge(req) {
      const r = await model.complete({ system: JUDGE_SYSTEM, prompt: judgePrompt(req) });
      const j = extractJSON(r.text) as { tier?: string } | undefined;
      const tier = j?.tier === "strong" || j?.tier === "related" ? j.tier : "rejected";
      return { tier, costUsd: r.costUsd };
    },
  };
}
