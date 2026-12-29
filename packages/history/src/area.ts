// AreaProfile (brief 5.3 output) and the statistical family prior (brief 5.4 layer 1).

import { appendEvent, type LedgerEvent } from "@foresight/core";
import { z } from "zod";
import { FAMILIES, type Family } from "./families.ts";
import type { History } from "./mine.ts";

const DAY = 86_400_000;

export const AreaProfileSchema = z.object({
  head: z.string().regex(/^[0-9a-f]{40,64}$/),
  asOf: z.iso.datetime(),
  area: z.string().min(1),
  scope: z.array(z.string()),
  newFiles: z.array(z.string()),
  neighbors: z.array(z.object({ path: z.string(), via: z.string(), support: z.number().int(), confidence: z.number() })),
  files: z.array(z.object({
    path: z.string(), commits: z.number().int(), churn: z.number().int(), size: z.number().int(), hotspot: z.number(),
    authors: z.array(z.string()), tickets: z.array(z.string()), isTest: z.boolean(), lastChanged: z.string(),
  })),
  tickets: z.array(z.string()),
  familyCounts: z.record(z.enum(FAMILIES), z.number().int()),
  evidence: z.array(z.object({ sha: z.string(), date: z.string(), subject: z.string(), family: z.enum(FAMILIES), tickets: z.array(z.string()) })),
  roadmap: z.array(z.object({ text: z.string(), source: z.string() })),
  window: z.object({ days: z.number(), halfLifeDays: z.number().nullable(), commits: z.number().int(), firstCommit: z.string().nullable() }),
});
export type AreaProfile = z.infer<typeof AreaProfileSchema>;

export interface AreaOptions { maxNeighbors?: number; maxEvidence?: number }

function commonDir(paths: string[]): string {
  if (paths.length === 0) return ".";
  const split = paths.map((p) => p.split("/").slice(0, -1));
  const first = split[0]!;
  let n = first.length;
  for (const s of split) {
    let i = 0;
    while (i < n && i < s.length && s[i] === first[i]) i++;
    n = i;
  }
  return n === 0 ? "." : first.slice(0, n).join("/");
}

/** Group commits into changes: commits sharing a tracker id are one change; others stand alone. */
export function changesOf<T extends { sha: string; tickets: string[] }>(commits: T[]): { id: string; commits: T[] }[] {
  const by = new Map<string, T[]>();
  for (const c of commits) {
    const id = c.tickets[0] ?? c.sha;
    (by.get(id) ?? by.set(id, []).get(id)!).push(c);
  }
  return [...by].map(([id, cs]) => ({ id, commits: cs }));
}

export function areaProfile(h: History, changed: string[], opts: AreaOptions = {}): AreaProfile {
  const maxNeighbors = opts.maxNeighbors ?? 10;
  const maxEvidence = opts.maxEvidence ?? 40;
  const scope = [...new Set(changed)].sort();
  const inScope = new Set(scope);
  const treeSet = new Set(h.tree);

  const best = new Map<string, { path: string; via: string; support: number; confidence: number }>();
  for (const r of h.rules) {
    if (!inScope.has(r.from) || inScope.has(r.to)) continue;
    const cur = best.get(r.to);
    if (!cur || r.confidence > cur.confidence || (r.confidence === cur.confidence && r.from < cur.via)) {
      best.set(r.to, { path: r.to, via: r.from, support: r.support, confidence: r.confidence });
    }
  }
  const neighbors = [...best.values()].sort((a, b) => b.confidence - a.confidence || (a.path < b.path ? -1 : 1)).slice(0, maxNeighbors);
  const areaFiles = new Set([...scope, ...neighbors.map((n) => n.path)]);
  const areaCommits = h.commits.filter((c) => c.files.some((f) => areaFiles.has(f.path)));

  const familyCounts = Object.fromEntries(FAMILIES.map((f) => [f, 0])) as Record<Family, number>;
  for (const ch of changesOf(areaCommits)) familyCounts[ch.commits[0]!.family]++;

  const nonTest = scope.filter((p) => !h.files[p]?.isTest && !/(^|\/)(test|tests|spec)\//.test(p) && !/\.(test|spec)\./.test(p));
  const oldest = h.commits[h.commits.length - 1];

  return {
    head: h.head,
    asOf: h.asOf,
    area: commonDir(nonTest.length > 0 ? nonTest : scope),
    scope,
    newFiles: scope.filter((p) => !treeSet.has(p) && !h.files[p]),
    neighbors,
    files: [...areaFiles].sort().flatMap((p) => (h.files[p] ? [{ ...h.files[p]! }] : [])),
    tickets: [...new Set(areaCommits.flatMap((c) => c.tickets))].sort((a, b) => a.localeCompare(b, "en", { numeric: true })),
    familyCounts,
    evidence: areaCommits.slice(0, maxEvidence).map((c) => ({ sha: c.sha.slice(0, 7), date: c.date.slice(0, 10), subject: c.subject, family: c.family, tickets: c.tickets })),
    roadmap: h.roadmap.map((r) => ({ ...r })),
    window: { days: h.windowDays, halfLifeDays: h.halfLifeDays, commits: h.commits.length, firstCommit: oldest ? oldest.date : null },
  };
}

export interface PriorEntry {
  family: Family;
  area: string;
  /** Distinct changes of this family in the area within the window. */
  observed: number;
  /** Recency-weighted changes per day. */
  rate: number;
  /** P(at least one change of this family in the area within the horizon). */
  p: number;
  horizonDays: number;
}

export interface PriorOptions {
  horizonDays?: number;
  /** Gamma(a, b) smoothing: pseudo-events and pseudo-days added to each family (default 0.1, 0). */
  pseudoEvents?: number;
}

/**
 * Poisson base rate per family: lambda = (weighted changes + a) / exposure, where exposure is the
 * recency-weighted number of days observed; p = 1 - exp(-lambda * horizon). Unseen families keep a small,
 * non-zero (long-tail) probability.
 */
export function familyPrior(h: History, profile: AreaProfile, opts: PriorOptions = {}): PriorEntry[] {
  const horizon = opts.horizonDays ?? 90;
  const a = opts.pseudoEvents ?? 0.1;
  const areaFiles = new Set([...profile.scope, ...profile.neighbors.map((n) => n.path)]);
  const areaCommits = h.commits.filter((c) => c.files.some((f) => areaFiles.has(f.path)));
  const asOf = Date.parse(h.asOf);
  const first = h.commits.length > 0 ? Date.parse(h.commits[h.commits.length - 1]!.date) : asOf;
  const spanDays = Math.max(1, Math.min(h.windowDays, (asOf - first) / DAY));
  const hl = h.halfLifeDays;
  const exposure = hl === null ? spanDays : (hl / Math.LN2) * (1 - 2 ** (-spanDays / hl));

  const w = Object.fromEntries(FAMILIES.map((f) => [f, 0])) as Record<Family, number>;
  const n = Object.fromEntries(FAMILIES.map((f) => [f, 0])) as Record<Family, number>;
  for (const ch of changesOf(areaCommits)) {
    const fam = ch.commits[0]!.family;
    n[fam]++;
    w[fam] += Math.max(...ch.commits.map((c) => c.weight));
  }
  return FAMILIES.map((family) => {
    const rate = (w[family] + a) / exposure;
    return { family, area: profile.area, observed: n[family], rate, p: 1 - Math.exp(-rate * horizon), horizonDays: horizon };
  }).sort((x, y) => y.p - x.p || (x.family < y.family ? -1 : 1));
}

export function recordAreaProfile(ledgerPath: string, profile: AreaProfile): LedgerEvent {
  return appendEvent(ledgerPath, { kind: "AreaProfile", payload: AreaProfileSchema.parse(profile) });
}
