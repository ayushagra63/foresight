import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { backtest, cassetteModel, llmJudge, type ForecastModel, type Judge } from "@foresight/timemachine";

const MAIN = fileURLToPath(new URL("../src/main.ts", import.meta.url));
const BUILD = fileURLToPath(new URL("../../../fixtures/todo-app/scripts/build-repo.mjs", import.meta.url));
let dir: string, repo: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "foresight-cli-bt-"));
  repo = join(dir, "todo");
  execFileSync(process.execPath, [BUILD, repo], { stdio: "pipe" });
});
afterAll(() => rmSync(dir, { recursive: true, force: true })); // only this test's temp folder

const cli = (...args: string[]) => spawnSync(process.execPath, [MAIN, "tm", "backtest", ...args], { encoding: "utf8" });

const FAMS = ["query-variant", "rule-change", "extend-entity", "new-consumer"];
const fakeForecaster: ForecastModel = {
  complete: async () => ({
    costUsd: 0,
    text: JSON.stringify({
      tickets: Array.from({ length: 8 }, (_, i) => ({
        id: `F${i + 1}`, family: FAMS[i % 4], area: "src", title: `Future ticket ${i + 1}`, story: "As a user, I can do more.",
        acceptance: ["Given a todo When I list Then it works"], rawP: 0.3,
      })),
    }),
  }),
};

describe("foresight tm backtest", () => {
  it("--plan prints the cutoffs and an estimate, and calls no model", () => {
    const out = join(dir, "plan");
    const r = cli(repo, "--plan", "--out", out);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/^plan: 3 cutoffs, at most \d+ judge calls; estimate up to \$\d+\.\d\d/m);
    expect(existsSync(join(out, "ledger.jsonl"))).toBe(false);
  });

  it("refuses to start when the estimate is over the budget, unless --yes", () => {
    const out = join(dir, "over");
    const r = cli(repo, "--budget", "0.01", "--out", out);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/over the budget \$0\.01; raise --budget or pass --yes/);
    expect(existsSync(join(out, "ledger.jsonl"))).toBe(false);
  });

  it("exits 2 on bad arguments", () => {
    expect(cli().status).toBe(2);
    expect(cli(repo, "--offline").stderr).toMatch(/--offline needs --cassette/);
    expect(cli(repo, "--horizons", "90,abc").status).toBe(2);
  });

  it("replays a cassette offline and reports every metric with CIs; each judge pair is asked once", async () => {
    const cassette = join(dir, "cassette");
    const fakeJudge: ForecastModel = { complete: async () => ({ costUsd: 0, text: '{"tier":"related","why":"same area"}' }) };
    const inner = llmJudge(cassetteModel(cassette, fakeJudge));
    const asked: string[] = []; // counted above the cassette, which would hide repeats
    const judge: Judge = { judge: (req) => (asked.push(JSON.stringify(req)), inner.judge(req)) };
    await backtest({ repo, model: cassetteModel(cassette, fakeForecaster), judge, workDir: join(dir, "rec") });
    expect(asked.length).toBeGreaterThan(0);
    expect(new Set(asked).size).toBe(asked.length);

    const out = join(dir, "replay");
    const r = cli(repo, "--offline", "--cassette", cassette, "--out", out);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain("FORECAST CONFIDENCE: LOW");
    for (const h of ["90", "180"]) expect(r.stdout).toMatch(new RegExp(`^${h} days, \\d+ real changes:`, "m"));
    expect(r.stdout).toMatch(/semantic hit rate {2}0% \[0-0%\]/);
    expect(r.stdout).toMatch(/related only {7}100%/);
    expect(r.stdout).toMatch(/area top-3 .* overall, .* when suggested/);
    expect(r.stdout).toMatch(/Brier {14}calibrated \d\.\d{3} \[/);
    const report = JSON.parse(readFileSync(join(out, "backtest.json"), "utf8"));
    expect(report.cutoffs).toHaveLength(3);
    expect(readFileSync(join(out, "ledger.jsonl"), "utf8")).toMatch(/"kind":"Backtest"/);
  }, 120_000);
});
