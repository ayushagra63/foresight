// Forecaster (brief 5.4): layer 1 is the statistical family prior (@foresight/history); layer 2 is one model
// call that writes 8-15 concrete, world-neutral future tickets, including "consequence tickets" the change
// itself invites. Probabilities always come from the family prior (calibrated when a calibrator exists),
// split across the family's tickets; the model's own number is kept as rawP and never called calibrated.

import { createHash } from "node:crypto";
import { appendEvent } from "@foresight/core";
import { FAMILIES, type AreaProfile, type Family, type PriorEntry } from "@foresight/history";
import { z } from "zod";
import { extractJSON, type ForecastModel } from "./model.ts";
import { checkNeutral } from "./neutral.ts";

export const FutureTicketDraftSchema = z.object({
  id: z.string().min(1),
  family: z.enum(FAMILIES),
  area: z.string().min(1),
  title: z.string().min(3),
  story: z.string().min(1),
  acceptance: z.array(z.string().min(1)).min(1),
  interfaceLevel: z.enum(["http", "cli", "library", "ui", "data"]).default("http"),
  rawP: z.number().min(0).max(1),
  evidence: z.array(z.string()).default([]),
});
export type FutureTicketDraft = z.infer<typeof FutureTicketDraftSchema>;

export interface FutureTicket extends FutureTicketDraft {
  /** Family prior split across the family's tickets. */
  priorP: number;
  /** calibrator(family prior) split the same way; null without a calibrator. */
  calibratedP: number | null;
  /** The probability to use: calibratedP when present, else priorP. */
  p: number;
  longTail: boolean;
}

export interface ChangeInput {
  ticket: { title: string; story?: string; acceptance?: string[] };
  /** Option name -> unified diff (one entry in backtests and check mode). */
  patches: Record<string, string>;
}

export interface ForecastInput {
  profile: AreaProfile;
  prior: PriorEntry[];
  change: ChangeInput;
  model: ForecastModel;
  /** Identifiers that exist in only one design (designSpecificIdentifiers). */
  designIds?: string[];
  calibrator?: (p: number) => number;
  minTickets?: number;
  maxTickets?: number;
  maxAttempts?: number;
  ledgerPath?: string;
  /** Extra fields for the Forecast ledger event (for example the backtest cutoff). */
  meta?: Record<string, string | number | boolean>;
  /** Cap on patch text sent to the model, per option (characters). */
  maxPatchChars?: number;
}

export interface Rejection { id: string; title: string; reason: string }

export interface Forecast {
  ok: boolean;
  reason?: string;
  tickets: FutureTicket[];
  rejected: Rejection[];
  warnings: string[];
  calibrated: boolean;
  attempts: number;
  costUsd: number;
  promptSha256: string;
  ledgerId?: string;
}

const FAMILY_HELP: Record<Family, string> = {
  "extend-entity": "a new field or option on an existing entity",
  "new-consumer": "a new screen, API client, integration, export or notification that uses the data",
  "rule-change": "business logic or validation changes",
  "query-variant": "a new filter, sort, search or report over existing data",
  "cross-cutting": "time zones, i18n, permissions, audit, tenancy and similar concerns across the code",
  "scale-perf": "performance and scale",
  "bugfix-class": "a class of bugs to fix",
  refactor: "restructuring with no behavior change",
  other: "anything else (use sparingly)",
};

export function forecastSystemPrompt(min: number, max: number, families: number): string {
  return [
    "You forecast the future work (tickets) a software change will lead to, for an experiment that implements",
    "each forecast ticket in several candidate designs and measures which design makes the future cheaper.",
    "",
    "Work families:",
    ...FAMILIES.map((f) => `- ${f}: ${FAMILY_HELP[f]}`),
    "",
    "Rules:",
    `- Write ${min} to ${max} concrete tickets covering at least ${families} families.`,
    "- Ground them in the history, the roadmap and the change itself. A change creates extension points: a new",
    "  field invites filter, sort, validation, export, reminder and migration tickets. Include such",
    "  consequence tickets. Consequences also come from combining the new field with what already exists:",
    "  existing fields and list options used together with it, and existing concerns (time zones,",
    "  permissions, i18n) applied to it.",
    "- Keep every ticket world-neutral: describe behavior at the interface (HTTP, CLI, library API, UI, data),",
    "  never internal names. Do not name functions, variables, constants or files that exist in only one of",
    "  the candidate designs. Names in today's ticket and in the existing code are fine.",
    "- Write each ticket the way it would arrive in the tracker: one coherent user-facing intent, small enough",
    "  for one or two developer-days. Do not split one concern into several thin tickets, and do not bundle",
    "  unrelated intents into one ticket. Give each testable Given/When/Then acceptance criteria.",
    "- rawP is your own probability that this ticket (or one with the same intent) arrives within the horizon.",
    "- evidence cites commits (short sha and subject) or roadmap items that support the ticket.",
    "",
    "Answer with one JSON object in a ```json fence and nothing else of substance:",
    '{"tickets":[{"id":"F1","family":"query-variant","area":"<area>","title":"...","story":"As a ..., I ...",',
    '"acceptance":["Given ... When ... Then ..."],"interfaceLevel":"http","rawP":0.5,"evidence":["..."]}]}',
  ].join("\n");
}

export function forecastPrompt(input: ForecastInput, horizonDays: number): string {
  const { profile: p, prior, change } = input;
  const maxPatch = input.maxPatchChars ?? 40_000;
  const lines: string[] = [];
  lines.push(`# Area: ${p.area} (as of ${p.asOf.slice(0, 10)}, commit ${p.head.slice(0, 7)})`, "");
  lines.push("## Files the change touches", ...p.scope.map((f) => `- ${f}${p.newFiles.includes(f) ? " (new)" : ""}`), "");
  if (p.neighbors.length) lines.push("## Files that usually change with them", ...p.neighbors.map((n) => `- ${n.path} (with ${n.via}, ${n.support} times, confidence ${n.confidence.toFixed(2)})`), "");
  if (p.files.length) {
    lines.push("## File signals (commits, churn, lines, authors)");
    for (const f of p.files) lines.push(`- ${f.path}: ${f.commits} commits, churn ${f.churn}, ${f.size} lines, ${f.authors.length} authors`);
    lines.push("");
  }
  lines.push(`## Recent changes in the area (${p.window.commits} commits in the last ${p.window.days} days)`);
  for (const e of p.evidence) lines.push(`- ${e.sha} ${e.date} [${e.family}] ${e.subject}`);
  lines.push("");
  if (p.tickets.length) lines.push(`Tracker ids seen in the area: ${p.tickets.join(", ")}`, "");
  if (p.roadmap.length) lines.push("## Roadmap (explicit future; the strongest signal)", ...p.roadmap.map((r) => `- ${r.text} (${r.source})`), "");
  lines.push(`## Base rates: P(at least one change of the family in this area within ${horizonDays} days)`);
  for (const x of prior) lines.push(`- ${x.family}: ${x.p.toFixed(2)} (${x.observed} seen)`);
  lines.push("", "## Today's change", `Title: ${change.ticket.title}`);
  if (change.ticket.story) lines.push(`Story: ${change.ticket.story}`);
  for (const a of change.ticket.acceptance ?? []) lines.push(`- ${a}`);
  for (const [name, patch] of Object.entries(change.patches)) {
    const body = patch.length > maxPatch ? patch.slice(0, maxPatch) + "\n... (truncated)" : patch;
    lines.push("", `### Candidate design ${name}`, "```diff", body, "```");
  }
  return lines.join("\n");
}

function draftsFrom(parsed: unknown): unknown[] | undefined {
  if (Array.isArray(parsed)) return parsed;
  if (parsed && typeof parsed === "object" && Array.isArray((parsed as { tickets?: unknown }).tickets)) return (parsed as { tickets: unknown[] }).tickets;
  return undefined;
}

function label(raw: unknown): { id: string; title: string } {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  return { id: String(o.id ?? "?"), title: String(o.title ?? "") };
}

export async function forecast(input: ForecastInput): Promise<Forecast> {
  const min = input.minTickets ?? 8;
  const max = input.maxTickets ?? 15;
  const maxAttempts = input.maxAttempts ?? 2;
  const ids = input.designIds ?? [];
  const horizonDays = input.prior[0]?.horizonDays ?? 90;
  const seenFamilies = input.prior.filter((x) => x.observed > 0 && x.family !== "other").length;
  const needFamilies = Math.min(4, Math.max(1, seenFamilies));
  const system = forecastSystemPrompt(min, max, needFamilies);
  const base = forecastPrompt(input, horizonDays);

  let feedback = "";
  let costUsd = 0;
  let attempts = 0;
  let kept: FutureTicketDraft[] = [];
  let rejected: Rejection[] = [];
  let problems: string[] = [];
  const warnings: string[] = [];
  let lastPrompt = base;

  while (attempts < maxAttempts) {
    attempts++;
    lastPrompt = feedback ? `${base}\n\n## Your previous answer had problems; fix them\n${feedback}` : base;
    const res = await input.model.complete({ system, prompt: lastPrompt });
    costUsd += res.costUsd;
    kept = [];
    rejected = [];
    problems = [];
    const drafts = draftsFrom(extractJSON(res.text));
    if (!drafts) {
      problems.push('no JSON object with a "tickets" array was found');
    } else {
      const usedIds = new Set<string>();
      for (const raw of drafts) {
        const parsed = FutureTicketDraftSchema.safeParse(raw);
        if (!parsed.success) {
          rejected.push({ ...label(raw), reason: `schema: ${parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}` });
          continue;
        }
        const n = checkNeutral(parsed.data, ids);
        if (!n.ok) {
          rejected.push({ id: parsed.data.id, title: parsed.data.title, reason: `names design-specific identifiers: ${n.identifiers.join(", ")}` });
          continue;
        }
        let id = parsed.data.id;
        for (let k = 2; usedIds.has(id); k++) id = `${parsed.data.id}-${k}`;
        usedIds.add(id);
        kept.push({ ...parsed.data, id });
      }
      if (kept.length > max) {
        warnings.push(`model wrote ${kept.length} valid tickets; kept the first ${max}`);
        kept = kept.slice(0, max);
      }
      if (kept.length < min) problems.push(`write at least ${min} valid tickets; only ${kept.length} survived the checks`);
      const fams = new Set(kept.map((t) => t.family)).size;
      if (fams < needFamilies) problems.push(`cover at least ${needFamilies} families; got ${fams}`);
    }
    if (problems.length === 0) break;
    feedback = [...problems.map((p) => `- ${p}`), ...rejected.map((r) => `- rejected ${r.id} "${r.title}": ${r.reason}`)].join("\n");
  }

  const ok = problems.length === 0;
  const tickets: FutureTicket[] = [];
  if (ok) {
    const count = new Map<Family, number>();
    for (const t of kept) count.set(t.family, (count.get(t.family) ?? 0) + 1);
    for (const t of kept) {
      const k = count.get(t.family)!;
      const fp = input.prior.find((x) => x.family === t.family)?.p ?? 0;
      const priorP = fp / k;
      const calibratedP = input.calibrator ? Math.min(1, Math.max(0, input.calibrator(fp))) / k : null;
      const p = calibratedP ?? priorP;
      tickets.push({ ...t, priorP, calibratedP, p, longTail: p < 0.1 });
    }
    const lt = tickets.filter((t) => t.longTail).length;
    if (lt * 2 > tickets.length) warnings.push(`long-tail tickets (p < 0.1) are the majority: ${lt} of ${tickets.length}`);
    if (!input.calibrator) warnings.push("probabilities are uncalibrated family base rates (no backtest calibration yet)");
  }

  const promptSha256 = createHash("sha256").update(system + "\n\n" + lastPrompt).digest("hex");
  const out: Forecast = {
    ok, tickets, rejected, warnings, calibrated: !!input.calibrator, attempts, costUsd, promptSha256,
    ...(ok ? {} : { reason: problems.join("; ") }),
  };
  if (input.ledgerPath) {
    const payload = JSON.parse(JSON.stringify({
      ...(input.meta ?? {}), area: input.profile.area, head: input.profile.head, horizonDays, ok, reason: out.reason ?? null,
      promptSha256, tickets, rejected, warnings, calibrated: out.calibrated, attempts, costUsd,
    }));
    out.ledgerId = appendEvent(input.ledgerPath, { kind: "Forecast", payload }).id;
  }
  return out;
}
