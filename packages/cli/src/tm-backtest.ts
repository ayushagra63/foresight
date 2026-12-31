// `foresight tm backtest <repo>` (brief 5.4): can the forecaster be trusted on this repo?
// It plans first (no model calls) and refuses to start when the upper-bound estimate is over the budget,
// unless --yes; while running, a budget guard stops it when the spend crosses the cap (brief 4.3).

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { BudgetGuard } from "@foresight/runner";
import { agentModel, backtest, cassetteModel, llmJudge, planBacktest, type BacktestReport, type CI, type ForecastModel } from "@foresight/timemachine";

export const BACKTEST_USAGE = [
  "usage: foresight tm backtest <repo> [options]",
  "  --out <dir>          where the report, ledger and frozen copies go (default ./foresight-backtest)",
  "  --horizons <days>    comma-separated horizons (default 90,180)",
  "  --every <days>       days between cutoffs (default 60)",
  "  --span <days>        how far back the cutoffs go (default 730)",
  "  --budget <usd>       spend cap for this run (default 15)",
  "  --cassette <dir>     record model calls there, and replay them on later runs",
  "  --offline            replay the cassette only; never call a model",
  "  --plan               print the plan and the cost estimate, then stop",
  "  --yes                start even when the estimate is over the budget",
].join("\n");

const pct = (c: CI) => `${(c.estimate * 100).toFixed(0)}% [${(c.lo * 100).toFixed(0)}-${(c.hi * 100).toFixed(0)}%] (n=${c.n})`;
const num = (c: CI) => `${c.estimate.toFixed(3)} [${c.lo.toFixed(3)}-${c.hi.toFixed(3)}]`;

export function formatReport(r: BacktestReport): string {
  const lines = [`backtest of ${r.repo}: ${r.cutoffs.length} cutoffs, $${r.costUsd.toFixed(2)}`];
  if (r.confidence === "low") lines.push("FORECAST CONFIDENCE: LOW (a target was missed; treat forecasts on this repo with care)");
  for (const h of Object.values(r.horizons)) {
    lines.push(
      `${h.horizonDays} days, ${h.realChanges} real changes:`,
      `  semantic hit rate  ${pct(h.semanticHitRate)}  target >= ${r.targets.semanticHitRate * 100}%`,
      `  related only       ${pct(h.relatedRate)}`,
      `  area top-3         ${pct(h.areaTop3.overall)} overall, ${pct(h.areaTop3.conditional)} when suggested; target >= ${r.targets.areaTop3 * 100}%`,
      `  Brier              calibrated ${num(h.brier.calibrated)}, raw ${num(h.brier.raw)}, base rate ${num(h.brier.baseRate)} (${h.brier.calibratedCutoffs} cutoffs)`,
    );
  }
  const failed = r.cutoffs.filter((c) => !c.forecastOk);
  for (const c of failed) lines.push(`  forecast failed at ${c.date.slice(0, 10)} ${c.sha.slice(0, 7)}: ${c.forecastReason ?? "unknown"}`);
  return lines.join("\n");
}

export async function tmBacktest(argv: string[]): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv, allowPositionals: true,
      options: {
        out: { type: "string" }, horizons: { type: "string" }, every: { type: "string" }, span: { type: "string" },
        budget: { type: "string" }, cassette: { type: "string" }, offline: { type: "boolean" }, plan: { type: "boolean" }, yes: { type: "boolean" },
      },
    });
  } catch (e) {
    process.stderr.write(`${(e as Error).message}\n${BACKTEST_USAGE}\n`);
    return 2;
  }
  const { values: v, positionals } = parsed;
  const nums = (s: string | undefined, d: number[]) => (s === undefined ? d : s.split(",").map(Number));
  const horizons = nums(v.horizons, [90, 180]);
  const [everyDays] = nums(v.every, [60]);
  const [spanDays] = nums(v.span, [730]);
  const [budget] = nums(v.budget, [15]);
  const bad = [...horizons, everyDays!, spanDays!, budget!].some((x) => !Number.isFinite(x) || x <= 0);
  if (positionals.length !== 1 || bad || (v.offline && !v.cassette)) {
    process.stderr.write(`${v.offline && !v.cassette ? "--offline needs --cassette\n" : ""}${BACKTEST_USAGE}\n`);
    return 2;
  }
  const repo = resolve(positionals[0]!);
  const out = resolve(v.out ?? "foresight-backtest");
  mkdirSync(out, { recursive: true });
  const base = { repo, horizons, everyDays: everyDays!, spanDays: spanDays!, workDir: join(out, "frozen") };

  const plan = planBacktest(base);
  process.stdout.write(`plan: ${plan.forecasts} cutoffs, at most ${plan.maxJudgeCalls} judge calls; estimate up to $${plan.estimateUsd.toFixed(2)} (budget $${budget!.toFixed(2)})\n`);
  for (const c of plan.cutoffs) process.stdout.write(`  ${c.date.slice(0, 10)} ${c.sha.slice(0, 7)} area ${c.area} files, real ${Object.entries(c.real).map(([h, n]) => `${n}@${h}d`).join(" ")}  ${c.change}\n`);
  if (plan.forecasts === 0) {
    process.stderr.write("no cutoffs: the history is shorter than one horizon, or too sparse\n");
    return 1;
  }
  if (v.plan) return 0;
  const offlineCost = v.offline ? 0 : plan.estimateUsd;
  if (offlineCost > budget! && !v.yes) {
    process.stderr.write(`estimate $${plan.estimateUsd.toFixed(2)} is over the budget $${budget!.toFixed(2)}; raise --budget or pass --yes\n`);
    return 1;
  }

  const guard = new BudgetGuard({ capUsd: budget! });
  const live = (role: string, maxBudgetUsd: number): ForecastModel | undefined => (v.offline ? undefined : agentModel({ role, maxBudgetUsd, guard, ledgerPath: join(out, "ledger.jsonl"), runsDir: join(out, "runs") }));
  const wrap = (m: ForecastModel | undefined): ForecastModel => {
    if (v.cassette) return cassetteModel(resolve(v.cassette), m);
    if (!m) throw new Error("unreachable: offline without a cassette");
    return m;
  };
  const report = await backtest({
    ...base, model: wrap(live("forecaster", 2)), judge: llmJudge(wrap(live("judge", 0.5))), ledgerPath: join(out, "ledger.jsonl"),
  });
  writeFileSync(join(out, "backtest.json"), JSON.stringify(report, (_k, x) => (typeof x === "number" && !Number.isFinite(x) ? null : x), 1) + "\n");
  process.stdout.write(formatReport(report) + `\nreport: ${join(out, "backtest.json")}\n`);
  return 0;
}
