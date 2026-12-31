// Measures the live forecaster and judge on the golden fixture over several fresh runs, so a prompt change is
// judged on its spread, not on one lucky or unlucky sample. Spends real money (about $0.55 per run).
//
//   node packages/timemachine/scripts/measure-fixture.ts --label after --runs 3 --out <dir>
//   node packages/timemachine/scripts/measure-fixture.ts --label rejudge --rejudge <cassette dir> --out <dir>
//
// Each run records into its own empty cassette under <dir>/<label>-<n>/ and writes <dir>/<label>-<n>.json.
// --rejudge replays the forecast stored in an existing cassette and judges it again with the current judge.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { areaProfile, changedFiles, familyPrior, mineHistory } from "@foresight/history";
import { agentModel, cassetteModel, designSpecificIdentifiers, forecast, llmJudge, matchForecasts, type ForecastModel } from "../src/index.ts";

const { values: args } = parseArgs({
  options: { label: { type: "string" }, runs: { type: "string", default: "1" }, out: { type: "string" }, rejudge: { type: "string" } },
});
if (!args.label || !args.out) throw new Error("--label and --out are required");
const OUT = resolve(args.out);
const FIX = join(dirname(fileURLToPath(import.meta.url)), "../../../fixtures/todo-app");
const read = (p: string) => readFileSync(join(FIX, p), "utf8");

const tmp = mkdtempSync(join(tmpdir(), "fs-m3-measure-"));
const repo = join(tmp, "todo");
execFileSync(process.execPath, [join(FIX, "scripts/build-repo.mjs"), repo], { stdio: "pipe" });
const a = read("designs/A.patch");
const b = read("designs/B.patch");
const t0 = JSON.parse(read("tickets/T0.json"));
const h = mineHistory(repo);
const profile = areaProfile(h, [...new Set([...changedFiles(a), ...changedFiles(b)])]);
const prior = familyPrior(h, profile, { horizonDays: 90 });
const designIds = designSpecificIdentifiers(repo, { A: a, B: b }, JSON.stringify(t0));
const truth = ["F1", "F2", "F4"].map((id) => JSON.parse(read(`tickets/${id}.json`)));
const reals = truth.map((t) => ({ id: t.id, subject: t.title, body: [t.story, ...t.acceptance].join("\n"), files: [] }));
console.log("loaded; starting model calls");

/** A model that returns the forecast stored in a cassette, whatever the prompt (for --rejudge). */
function storedForecast(dir: string): ForecastModel {
  for (const f of readdirSync(dir)) {
    const e = JSON.parse(readFileSync(join(dir, f), "utf8"));
    if (String(e.request.system).startsWith("You forecast")) return { complete: async () => e.response };
  }
  throw new Error(`no forecaster call in ${dir}`);
}

async function one(n: number) {
  const name = `${args.label}-${n}`;
  const dir = join(OUT, name);
  if (existsSync(dir)) throw new Error(`${dir} exists; pick a new label`);
  mkdirSync(dir, { recursive: true });
  const fmodel = args.rejudge ? storedForecast(resolve(args.rejudge)) : cassetteModel(dir, agentModel({ role: "forecaster", maxBudgetUsd: 2 }));
  const f = await forecast({ profile, prior, change: { ticket: { title: t0.title, story: t0.story, acceptance: t0.acceptance }, patches: { A: a, B: b } }, model: fmodel, designIds });
  const judge = llmJudge(cassetteModel(dir, agentModel({ role: "judge", maxBudgetUsd: 1 })));
  const m = f.ok ? await matchForecasts(f.tickets, reals, judge) : [];
  const title = (id: string | null) => f.tickets.find((t) => t.id === id)?.title ?? null;
  const summary = {
    name, ok: f.ok, reason: f.reason ?? null, attempts: f.attempts, rejected: f.rejected,
    tickets: f.tickets.map((t) => `${t.id} [${t.family}] ${t.title}`),
    families: new Set(f.tickets.map((t) => t.family)).size,
    matches: m.map((x) => ({ real: x.realId, tier: x.tier, forecast: title(x.forecastId), judged: x.judged.map((j) => `${j.tier}: ${title(j.forecastId)}`) })),
    costUsd: (args.rejudge ? 0 : f.costUsd) + m.reduce((s, x) => s + x.costUsd, 0),
  };
  writeFileSync(join(OUT, `${name}.json`), JSON.stringify(summary, null, 1) + "\n");
  console.log(`${name}: ${m.map((x) => `${x.realId}=${x.tier}`).join(" ")}  $${summary.costUsd.toFixed(2)}`);
}

try {
  const runs = Number(args.runs);
  const results = await Promise.allSettled(Array.from({ length: runs }, (_, i) => one(i + 1)));
  for (const r of results) if (r.status === "rejected") console.error("run failed:", r.reason);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
