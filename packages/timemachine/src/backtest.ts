// `tm backtest` (brief 5.4): can the forecaster be trusted on this repo?
// 1. cutoffs every 60 days over the last 2 years, each followed by a full horizon;
// 2. freeze the repo at each cutoff (only the cutoff's ancestors: no later commits, refs, tags, reflog or
//    objects), so nothing the forecaster reads can come from the future;
// 3. mine and forecast on the frozen copy, and write the forecast to the ledger *before* any judging;
// 4. collect the real changes that touched the area in (T0, T0 + horizon], leaving out bot commits and bare
//    version releases (isHousekeeping); cutoffs skip them too;
// 5. match (retrieval + judge, three tiers, D5), and score area top-3 co-change (D6) and the prior's Brier
//    score, calibrated out of sample (only on cutoffs whose horizon ended before the one being scored).

import { mkdirSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { appendEvent } from "@foresight/core";
import { areaProfile, changedFiles, changesOf, familyPrior, git, isHousekeeping, mineHistory, readCommits, type MineOptions } from "@foresight/history";
import { clusterBootstrap, fitIsotonic, reliabilityBins } from "@foresight/stats";
import { forecast } from "./forecaster.ts";
import { matchForecasts, type Judge, type RealChange, type Tier } from "./match.ts";
import type { ForecastModel } from "./model.ts";

const DAY = 86_400_000;

export interface Cutoff { date: string; sha: string }

export function cutoffs(repo: string, o: { everyDays?: number; spanDays?: number; horizonDays?: number; minCommits?: number } = {}): Cutoff[] {
  const every = o.everyDays ?? 60, span = o.spanDays ?? 730, horizon = o.horizonDays ?? 90, minCommits = o.minCommits ?? 5;
  const head = Date.parse(git(repo, ["log", "-1", "--format=%cI", "HEAD"]).trim());
  const out: Cutoff[] = [];
  for (let t = head - span * DAY; t + horizon * DAY <= head; t += every * DAY) {
    const date = new Date(t).toISOString();
    // The cutoff is the last commit a person made for a ticket: a version bump or a bot's dependency update
    // is not a change anyone would forecast from.
    const sha = git(repo, ["log", "-n", "200", "--no-merges", `--before=${date}`, "--format=%H%x1f%aN%x1f%s", "HEAD"])
      .split("\n").map((l) => l.split("\x1f")).find(([h, author, subject]) => h && !isHousekeeping({ author: author ?? "", subject: subject ?? "" }))?.[0];
    if (!sha) continue;
    if (Number(git(repo, ["rev-list", "--count", sha]).trim()) < minCommits) continue;
    out.push({ date, sha });
  }
  return out;
}

/** A new repo at `dest` holding only `sha` and its ancestors, checked out on `main`, with no remote. */
export function freezeAt(repo: string, sha: string, dest: string): string {
  rmSync(dest, { recursive: true, force: true });
  mkdirSync(dest, { recursive: true });
  git(dest, ["init", "-q", "--initial-branch=main"]);
  git(dest, ["fetch", "-q", "--no-tags", "--no-write-fetch-head", resolve(repo), sha]);
  git(dest, ["update-ref", "refs/heads/main", sha]);
  git(dest, ["reset", "-q", "--hard", "main"]);
  git(dest, ["reflog", "expire", "--expire=now", "--all"]);
  rmSync(`${dest}/.git/FETCH_HEAD`, { force: true });
  rmSync(`${dest}/.git/ORIG_HEAD`, { force: true });
  return dest;
}

/** Changes (grouped by tracker id) after the cutoff date and within the horizon that touched `area`. */
export function realChanges(repo: string, cutoffSha: string, cutoffDate: string, horizonDays: number, area: string[]): RealChange[] {
  const t0 = Date.parse(cutoffDate), t1 = t0 + horizonDays * DAY;
  const inArea = new Set(area);
  const future = readCommits(repo, [`${cutoffSha}..HEAD`]).filter((c) => {
    const t = Date.parse(c.date);
    return t > t0 && t <= t1 && !isHousekeeping(c);
  });
  const out: RealChange[] = [];
  for (const g of changesOf([...future].reverse())) {
    const files = [...new Set(g.commits.flatMap((c) => c.files.map((f) => f.path)))];
    if (!files.some((f) => inArea.has(f))) continue;
    const first = g.commits[0]!;
    const rest = g.commits.slice(1).map((c) => `${c.subject}\n${c.body}`.trim());
    out.push({ id: g.id, subject: first.subject, body: [first.body, ...rest].filter(Boolean).join("\n\n"), files, family: first.family, commits: g.commits.map((c) => c.sha), date: first.date });
  }
  return out;
}

export interface CI { estimate: number; lo: number; hi: number; n: number }

export interface ReliabilityRow { lo: number; hi: number; count: number; meanP: number; meanY: number }

export interface HorizonReport {
  horizonDays: number;
  realChanges: number;
  semanticHitRate: CI;
  relatedRate: CI;
  areaTop3: { conditional: CI; overall: CI; queries: number; withSuggestions: number };
  brier: { raw: CI; calibrated: CI; baseRate: CI; pairs: number; calibratedCutoffs: number };
  reliability: ReliabilityRow[];
}

export interface CutoffReport {
  date: string;
  sha: string;
  frozenDir: string;
  change: { subject: string; files: string[] };
  /** The change's files plus their co-change neighbors. */
  area: string[];
  forecastOk: boolean;
  forecastReason?: string;
  forecastLedgerId?: string;
  tickets: number;
  costUsd: number;
  perHorizon: Record<string, { real: number; strong: number; related: number; queries: number; withSuggestions: number; hits: number }>;
}

export interface BacktestReport {
  repo: string;
  cutoffs: CutoffReport[];
  horizons: Record<string, HorizonReport>;
  targets: { semanticHitRate: number; areaTop3: number };
  confidence: "ok" | "low";
  costUsd: number;
}

export interface BacktestOptions {
  repo: string;
  model: ForecastModel;
  judge: Judge;
  workDir: string;
  horizons?: number[];
  everyDays?: number;
  spanDays?: number;
  ledgerPath?: string;
  seed?: number;
  /** Candidates per real change sent to the judge. */
  k?: number;
  mine?: MineOptions;
  minCommits?: number;
}

/** Freeze the repo at a cutoff and work out today's change and its area; no model calls. */
export function prepareCutoff(repo: string, c: Cutoff, i: number, workDir: string, mine?: MineOptions) {
  const frozenDir = freezeAt(repo, c.sha, resolve(workDir, `${String(i).padStart(2, "0")}-${c.sha.slice(0, 10)}`));
  const h = mineHistory(frozenDir, mine ?? {});
  const headCommit = h.commits[0]!;
  const changeCommits = headCommit.tickets.length ? h.commits.filter((x) => x.tickets[0] === headCommit.tickets[0]) : [headCommit];
  const diff = [...changeCommits].reverse().map((x) => git(frozenDir, ["show", "--format=", "--no-color", "--no-renames", x.sha])).join("\n");
  const scope = changedFiles(diff);
  const profile = areaProfile(h, scope);
  const area = [...profile.scope, ...profile.neighbors.map((n) => n.path)];
  return { frozenDir, h, headCommit, diff, scope, profile, area };
}

export interface BacktestPlan {
  cutoffs: { date: string; sha: string; change: string; area: number; real: Record<string, number> }[];
  forecasts: number;
  /** Upper bound: every real change in the longest horizon sends k candidates to the judge (pairs are judged once). */
  maxJudgeCalls: number;
  estimateUsd: number;
}

/** Rough per-call costs for the estimate (observed on the fixture, rounded up). */
export const COST_PER_CALL = { forecast: 0.3, judge: 0.03 } as const;

/** What a backtest would do and an upper-bound cost, without any model call. */
export function planBacktest(o: Omit<BacktestOptions, "model" | "judge" | "ledgerPath" | "seed">): BacktestPlan {
  const horizons = o.horizons ?? [90, 180];
  const k = o.k ?? 5;
  const cs = cutoffs(o.repo, { everyDays: o.everyDays ?? 60, spanDays: o.spanDays ?? 730, horizonDays: Math.max(...horizons), ...(o.minCommits ? { minCommits: o.minCommits } : {}) });
  const rows: BacktestPlan["cutoffs"] = [];
  let judgeCalls = 0;
  cs.forEach((c, i) => {
    const { headCommit, area } = prepareCutoff(o.repo, c, i, o.workDir, o.mine);
    const real: Record<string, number> = {};
    for (const hz of horizons) real[String(hz)] = realChanges(o.repo, c.sha, c.date, hz, area).length;
    judgeCalls += real[String(Math.max(...horizons))]! * k;
    rows.push({ date: c.date, sha: c.sha, change: headCommit.subject, area: area.length, real });
  });
  return { cutoffs: rows, forecasts: cs.length, maxJudgeCalls: judgeCalls, estimateUsd: cs.length * COST_PER_CALL.forecast + judgeCalls * COST_PER_CALL.judge };
}

export const TARGETS = { semanticHitRate: 0.5, areaTop3: 0.6 } as const;

interface Pairs { date: number; p: number[]; y: (0 | 1)[] }

function ratioCI<T>(clusters: T[], num: (c: T) => number, den: (c: T) => number, seed: number): CI {
  const stat = (s: T[]) => {
    let a = 0, b = 0;
    for (const c of s) { a += num(c); b += den(c); }
    return b === 0 ? 0 : a / b;
  };
  const n = clusters.reduce((s, c) => s + den(c), 0);
  if (clusters.length === 0 || n === 0) return { estimate: 0, lo: 0, hi: 0, n };
  const r = clusterBootstrap({ clusters, statistic: stat, resamples: 4000, conf: 0.95, method: "percentile", seed });
  return { estimate: r.estimate, lo: Math.min(r.lo, r.estimate), hi: Math.max(r.hi, r.estimate), n };
}

function topRules(rules: { from: string; to: string; confidence: number }[], file: string): string[] {
  return rules.filter((r) => r.from === file).sort((a, b) => b.confidence - a.confidence || (a.to < b.to ? -1 : 1)).slice(0, 3).map((r) => r.to);
}

export async function backtest(o: BacktestOptions): Promise<BacktestReport> {
  const horizons = o.horizons ?? [90, 180];
  const maxH = Math.max(...horizons);
  const seed = o.seed ?? 0;
  const cs = cutoffs(o.repo, { everyDays: o.everyDays ?? 60, spanDays: o.spanDays ?? 730, horizonDays: maxH, ...(o.minCommits ? { minCommits: o.minCommits } : {}) });
  const reports: CutoffReport[] = [];
  const pairsBy = new Map<number, Pairs[]>(horizons.map((h) => [h, []]));
  let costUsd = 0;
  // A real change inside the short horizon is also inside the long one: judge each pair once.
  const verdicts = new Map<string, Promise<{ tier: Tier; costUsd: number }>>();
  const judge: Judge = {
    judge(req) {
      const key = JSON.stringify([req.forecast, req.real.id, req.real.subject, req.real.body]);
      const hit = verdicts.get(key);
      if (hit) return hit.then((r) => ({ tier: r.tier, costUsd: 0 }));
      const p = o.judge.judge(req);
      verdicts.set(key, p);
      return p;
    },
  };

  for (let i = 0; i < cs.length; i++) {
    const c = cs[i]!;
    const { frozenDir, h, headCommit, diff, scope, profile, area } = prepareCutoff(o.repo, c, i, o.workDir, o.mine);

    const f = await forecast({
      profile, prior: familyPrior(h, profile, { horizonDays: Math.min(...horizons) }), model: o.model,
      change: { ticket: { title: headCommit.subject, story: headCommit.body }, patches: { change: diff } },
      ...(o.ledgerPath ? { ledgerPath: o.ledgerPath } : {}),
      meta: { cutoff: c.sha, cutoffDate: c.date, mode: "backtest" },
    });
    costUsd += f.costUsd;

    const rep: CutoffReport = {
      date: c.date, sha: c.sha, frozenDir, change: { subject: headCommit.subject, files: scope }, area, forecastOk: f.ok,
      ...(f.reason ? { forecastReason: f.reason } : {}), ...(f.ledgerId ? { forecastLedgerId: f.ledgerId } : {}),
      tickets: f.tickets.length, costUsd: f.costUsd, perHorizon: {},
    };

    for (const hz of horizons) {
      const reals = realChanges(o.repo, c.sha, c.date, hz, area);
      const matches = f.ok ? await matchForecasts(f.tickets, reals, judge, { k: o.k ?? 5 }) : [];
      for (const m of matches) { costUsd += m.costUsd; rep.costUsd += m.costUsd; }

      // Area top-3: for every later commit with 2+ files, query each file's top-3 co-change partners.
      const t0 = Date.parse(c.date), t1 = t0 + hz * DAY;
      let queries = 0, withSuggestions = 0, hits = 0;
      for (const fc of readCommits(o.repo, [`${c.sha}..HEAD`])) {
        const t = Date.parse(fc.date);
        if (t <= t0 || t > t1 || isHousekeeping(fc)) continue;
        const files = new Set(fc.files.map((x) => x.path));
        if (files.size < 2 || files.size > (o.mine?.maxFilesPerCommit ?? 30)) continue;
        for (const file of files) {
          queries++;
          const s = topRules(h.rules, file);
          if (s.length === 0) continue;
          withSuggestions++;
          if (s.some((x) => x !== file && files.has(x))) hits++;
        }
      }

      const prior = familyPrior(h, profile, { horizonDays: hz });
      const fams = new Set(reals.map((r) => r.family));
      pairsBy.get(hz)!.push({ date: t0, p: prior.map((x) => x.p), y: prior.map((x) => (fams.has(x.family) ? 1 : 0)) });

      rep.perHorizon[String(hz)] = {
        real: reals.length,
        strong: matches.filter((m) => m.tier === "strong").length,
        related: matches.filter((m) => m.tier === "related").length,
        queries, withSuggestions, hits,
      };
    }
    reports.push(rep);
  }

  const out: Record<string, HorizonReport> = {};
  for (const hz of horizons) {
    const key = String(hz);
    const per = reports.map((r) => r.perHorizon[key]!);
    const all = pairsBy.get(hz)!;
    const evalClusters: { raw: number; cal: number; base: number; n: number; p: number[]; y: (0 | 1)[] }[] = [];
    for (const cur of all) {
      const train = all.filter((x) => x.date + hz * DAY <= cur.date);
      if (train.length === 0) continue;
      const tp = train.flatMap((x) => x.p), ty = train.flatMap((x) => x.y);
      const idx = tp.map((_, i) => i).sort((a, b) => tp[a]! - tp[b]!);
      const iso = fitIsotonic(idx.map((i) => tp[i]!), idx.map((i) => ty[i]!));
      const base = ty.reduce((s: number, v) => s + v, 0) / ty.length;
      const cal = cur.p.map((p) => Math.min(1, Math.max(0, iso.predict(p))));
      const sq = (ps: number[]) => ps.reduce((s, p, i) => s + (p - cur.y[i]!) ** 2, 0);
      evalClusters.push({ raw: sq(cur.p), cal: sq(cal), base: sq(cur.p.map(() => base)), n: cur.p.length, p: cal, y: cur.y });
    }
    const bins = reliabilityBins(evalClusters.flatMap((c) => c.p), evalClusters.flatMap((c) => c.y), 10);
    out[key] = {
      horizonDays: hz,
      realChanges: per.reduce((s, x) => s + x.real, 0),
      semanticHitRate: ratioCI(per, (x) => x.strong, (x) => x.real, seed),
      relatedRate: ratioCI(per, (x) => x.related, (x) => x.real, seed),
      areaTop3: {
        conditional: ratioCI(per, (x) => x.hits, (x) => x.withSuggestions, seed),
        overall: ratioCI(per, (x) => x.hits, (x) => x.queries, seed),
        queries: per.reduce((s, x) => s + x.queries, 0),
        withSuggestions: per.reduce((s, x) => s + x.withSuggestions, 0),
      },
      brier: {
        raw: ratioCI(evalClusters, (c) => c.raw, (c) => c.n, seed),
        calibrated: ratioCI(evalClusters, (c) => c.cal, (c) => c.n, seed),
        baseRate: ratioCI(evalClusters, (c) => c.base, (c) => c.n, seed),
        pairs: evalClusters.reduce((s, c) => s + c.n, 0),
        calibratedCutoffs: evalClusters.length,
      },
      reliability: bins.map((b) => ({ lo: b.lo, hi: b.hi, count: b.n, meanP: b.meanP, meanY: b.meanY })),
    };
  }

  const missed = Object.values(out).some((m) => m.semanticHitRate.estimate < TARGETS.semanticHitRate || m.areaTop3.overall.estimate < TARGETS.areaTop3);
  const report: BacktestReport = { repo: resolve(o.repo), cutoffs: reports, horizons: out, targets: { ...TARGETS }, confidence: missed ? "low" : "ok", costUsd };
  if (o.ledgerPath) {
    appendEvent(o.ledgerPath, {
      kind: "Backtest",
      payload: JSON.parse(JSON.stringify({ ...report, cutoffs: reports.map((r) => ({ date: r.date, sha: r.sha, forecastLedgerId: r.forecastLedgerId ?? null, forecastOk: r.forecastOk, perHorizon: r.perHorizon })) }, (_k, v) => (typeof v === "number" && !Number.isFinite(v) ? null : v))),
    });
  }
  return report;
}
