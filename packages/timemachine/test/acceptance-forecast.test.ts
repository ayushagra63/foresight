// M3 acceptance: forecaster pipeline and `tm backtest` (brief 5.4, D5, D6; M3 row of brief section 9).
// Hashed in docs/acceptance.sha256; change it only on purpose, then re-hash.
//
// Model calls are fakes here, so every number below is known by construction. The live forecast on the
// golden fixture (F1, F2, F4 or semantic matches) is acceptance-forecast-fixture.test.ts.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { verifyLedger } from "@foresight/core";
import { areaProfile, changedFiles, familyPrior, mineHistory, type Family } from "@foresight/history";
import {
  CassetteMissError,
  backtest,
  cassetteModel,
  checkNeutral,
  cutoffs,
  designSpecificIdentifiers,
  forecast,
  freezeAt,
  realChanges,
  type ForecastModel,
  type Judge,
} from "../src/index.ts";

const FIX = join(dirname(fileURLToPath(import.meta.url)), "../../../fixtures/todo-app");
const tmp = mkdtempSync(join(tmpdir(), "fs-m3-tm-"));
const MARKER = "FORESIGHT-FUTURE-MARKER-m3-91b2";
const DAY = 86_400_000;

function git(cwd: string, args: string[], env: Record<string, string> = {}): string {
  return execFileSync("git", args, {
    cwd, encoding: "utf8", maxBuffer: 64 << 20,
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: cwd, GIT_CONFIG_NOSYSTEM: "1", ...env },
  }).trim();
}

function commit(dir: string, iso: string, message: string, files: Record<string, string>): string {
  for (const [p, c] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), c);
  }
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", message], {
    GIT_AUTHOR_NAME: "Dev", GIT_AUTHOR_EMAIL: "dev@example.com", GIT_AUTHOR_DATE: iso,
    GIT_COMMITTER_NAME: "Dev", GIT_COMMITTER_EMAIL: "dev@example.com", GIT_COMMITTER_DATE: iso,
  });
  return git(dir, ["rev-parse", "HEAD"]);
}

// A ten-title cycle, one commit every 9 days, so every 90-day window holds exactly 10 commits (one of each
// title) and every 180-day window exactly 20. Titles 0..8 change src/list.js with its test; title 9 adds two
// brand-new files that nothing else ever touches.
const TITLES = [
  "filter the list by owner",
  "sort the list by name",
  "add a color field to items",
  "reject names longer than 80 characters",
  "search items by keyword",
  "add a notes field to items",
  "paginate the item list",
  "fix crash on an empty list",
  "refactor the list handler",
  "add an export script",
];
const START = Date.UTC(2024, 0, 1);
const N_COMMITS = 120; // 2024-01-01 .. 2026-12-07

function cycleRepo(dir: string, plant?: { atIndex: number }): { repo: string; shas: string[] } {
  mkdirSync(dir, { recursive: true });
  git(dir, ["init", "-q", "-b", "main"]);
  const shas: string[] = [];
  for (let i = 0; i < N_COMMITS; i++) {
    const iso = new Date(START + i * 9 * DAY).toISOString();
    const t = i % 10;
    const planted = plant && i === plant.atIndex;
    const body = planted ? `\n\nNotes: ${MARKER}` : "";
    const files: Record<string, string> =
      t === 9
        ? { [`src/export-${i}.js`]: `// export ${i}\n`, [`docs/export-${i}.md`]: `export ${i}\n` }
        : { "src/list.js": `// ${TITLES[t]} (${i})\n${planted ? `// ${MARKER}\n` : ""}`, "test/list.test.js": `// test ${i}\n` };
    shas.push(commit(dir, iso, `T-${i + 1}: ${TITLES[t]}${body}`, files));
    if (planted) {
      git(dir, ["tag", "-a", `v-${i}`, "-m", `release ${MARKER}`], { GIT_COMMITTER_NAME: "Dev", GIT_COMMITTER_EMAIL: "dev@example.com", GIT_COMMITTER_DATE: iso });
      git(dir, ["branch", `future-${MARKER}`]);
    }
  }
  return { repo: dir, shas };
}

/** Fake forecaster: the same 8 tickets every time; 6 of them are titles from the cycle. */
function fakeTickets(): unknown[] {
  const fam: Family[] = ["query-variant", "query-variant", "extend-entity", "rule-change", "query-variant", "extend-entity", "new-consumer", "cross-cutting"];
  const titles = [...TITLES.slice(0, 6), "show items on a map", "translate the item list"];
  return titles.map((title, i) => ({
    id: `F${i + 1}`, family: fam[i], area: "list", title, story: `As a user, ${title}.`,
    acceptance: [`Given the list, When I ask, Then ${title}.`], interfaceLevel: "http", rawP: 0.5, evidence: [],
  }));
}

interface Call { system: string; prompt: string }
function spyModel(responses: (() => unknown)[] = [() => ({ tickets: fakeTickets() })]): ForecastModel & { calls: Call[] } {
  const calls: Call[] = [];
  return {
    calls,
    async complete(req) {
      calls.push(req);
      const r = responses[Math.min(calls.length - 1, responses.length - 1)]!();
      return { text: "Here you go:\n```json\n" + JSON.stringify(r) + "\n```\n", costUsd: 0.01 };
    },
  };
}

const norm = (s: string) => s.toLowerCase().replace(/^t-\d+:\s*/, "").trim();
function exactJudge(ledgerPath?: string): Judge & { seen: string[]; ledgerLinesAtCall: number[] } {
  const seen: string[] = [];
  const ledgerLinesAtCall: number[] = [];
  return {
    seen, ledgerLinesAtCall,
    async judge({ forecast: f, real }) {
      seen.push(JSON.stringify({ f, real }));
      if (ledgerPath) ledgerLinesAtCall.push(existsSync(ledgerPath) ? readFileSync(ledgerPath, "utf8").split("\n").filter(Boolean).length : 0);
      return { tier: norm(f.title) === norm(real.subject) ? "strong" : "rejected", costUsd: 0 };
    },
  };
}

/** Every byte a forecaster could read in a frozen repo: the working tree, .git, and every object. */
function everythingIn(dir: string): string {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      out.push(p);
      if (statSync(p).isDirectory()) walk(p); else out.push(readFileSync(p, "latin1"));
    }
  };
  walk(dir);
  out.push(git(dir, ["cat-file", "--batch-all-objects", "--batch", "--unordered"]));
  out.push(git(dir, ["for-each-ref"]), git(dir, ["reflog", "--all"]));
  return out.join("\n");
}

let fixtureRepo: string;
beforeAll(() => {
  fixtureRepo = join(tmp, "todo");
  execFileSync(process.execPath, [join(FIX, "scripts/build-repo.mjs"), fixtureRepo], { stdio: "pipe" });
}, 120_000);
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe("M3 forecaster: world-neutral tickets (brief 5.4)", () => {
  it("finds the identifiers and files that only one design has", () => {
    const ids = designSpecificIdentifiers(fixtureRepo, {
      A: readFileSync(join(FIX, "designs/A.patch"), "utf8"),
      B: readFileSync(join(FIX, "designs/B.patch"), "utf8"),
    }, readFileSync(join(FIX, "tickets/T0.json"), "utf8"));
    for (const x of ["dueAt", "applyQuery", "src/query.js", "query.js", "dueText"]) expect(ids).toContain(x);
    for (const x of ["dueDate", "sort", "todos", "priority", "createdAt", "src/routes/todos.js"]) expect(ids).not.toContain(x);
  });

  it("rejects a ticket that names one of them, and passes the fixture's own future tickets", () => {
    const ids = ["dueAt", "query.js", "src/query.js"];
    const bad = { title: "Index dueAt for speed", story: "x", acceptance: ["y"] };
    const r = checkNeutral(bad, ids);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.identifiers).toEqual(["dueAt"]);
    expect(checkNeutral({ title: "Make the due date sortable", story: "dueDate stays", acceptance: ["z"] }, ids).ok).toBe(true);
    expect(checkNeutral({ title: "Remove the dueAtom feature", story: "", acceptance: [] }, ids).ok).toBe(true); // whole words only
    const fixtureIds = designSpecificIdentifiers(fixtureRepo, {
      A: readFileSync(join(FIX, "designs/A.patch"), "utf8"), B: readFileSync(join(FIX, "designs/B.patch"), "utf8"),
    }, readFileSync(join(FIX, "tickets/T0.json"), "utf8"));
    for (const f of ["F1", "F2", "F3", "F4", "F5"]) {
      const t = JSON.parse(readFileSync(join(FIX, `tickets/${f}.json`), "utf8"));
      expect(checkNeutral(t, fixtureIds), f).toEqual({ ok: true });
    }
  });
});

describe("M3 forecaster: pipeline with a fake model", () => {
  const setup = () => {
    const h = mineHistory(fixtureRepo);
    const a = readFileSync(join(FIX, "designs/A.patch"), "utf8");
    const b = readFileSync(join(FIX, "designs/B.patch"), "utf8");
    const profile = areaProfile(h, [...new Set([...changedFiles(a), ...changedFiles(b)])]);
    const prior = familyPrior(h, profile, { horizonDays: 90 });
    const t0 = JSON.parse(readFileSync(join(FIX, "tickets/T0.json"), "utf8"));
    const designIds = designSpecificIdentifiers(fixtureRepo, { A: a, B: b }, JSON.stringify(t0));
    return { h, profile, prior, change: { ticket: t0, patches: { A: a, B: b } }, designIds };
  };

  it("sends the AreaProfile, the prior, the roadmap and the change itself; returns 8-15 schema-valid tickets", async () => {
    const s = setup();
    const model = spyModel();
    const ledgerPath = join(tmp, "forecast-ledger.jsonl");
    const f = await forecast({ ...s, model, ledgerPath });
    expect(f.ok).toBe(true);
    expect(model.calls).toHaveLength(1);
    const { system, prompt } = model.calls[0]!;
    for (const fam of ["extend-entity", "new-consumer", "rule-change", "query-variant", "cross-cutting", "scale-perf", "bugfix-class", "refactor"]) expect(system).toContain(fam);
    expect(system).toMatch(/consequence tickets/i);
    expect(prompt).toContain("International launch (Q3 2027)");
    expect(prompt).toContain("TODO-27");
    expect(prompt).toContain("src/routes/todos.js");
    expect(prompt).toContain("Add due dates and sort by them");
    expect(prompt).toContain(s.change.patches.A.split("\n").find((l) => l.startsWith("+") && l.includes("dueDate"))!);
    expect(prompt).toContain(String(s.prior[0]!.p.toFixed(2)));
    expect(f.tickets.length).toBeGreaterThanOrEqual(8);
    expect(f.tickets.length).toBeLessThanOrEqual(15);
    expect(new Set(f.tickets.map((t) => t.family)).size).toBeGreaterThanOrEqual(4);
    expect(verifyLedger(ledgerPath)).toEqual({ ok: true, count: 1 });
    const ev = JSON.parse(readFileSync(ledgerPath, "utf8").trim());
    expect(ev.kind).toBe("Forecast");
    expect(ev.id).toBe(f.ledgerId);
    expect(ev.payload.tickets).toHaveLength(f.tickets.length);
    expect(ev.payload.promptSha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it("probabilities come from the family prior, split across the family's tickets; raw LLM numbers are never called calibrated", async () => {
    const s = setup();
    const f = await forecast({ ...s, model: spyModel() });
    expect(f.calibrated).toBe(false);
    for (const t of f.tickets) {
      expect(t.calibratedP).toBeNull();
      expect(t.rawP).toBe(0.5);
      expect(t.longTail).toBe(t.p < 0.1);
    }
    const byFam = new Map<string, number>();
    for (const t of f.tickets) byFam.set(t.family, (byFam.get(t.family) ?? 0) + t.p);
    for (const [fam, sum] of byFam) expect(sum).toBeCloseTo(s.prior.find((x) => x.family === fam)!.p, 12);
    // With a calibrator, calibratedP = calibrator(prior) / k, and p uses it.
    const g = await forecast({ ...s, model: spyModel(), calibrator: (p) => p / 2 });
    expect(g.calibrated).toBe(true);
    const qv = g.tickets.filter((t) => t.family === "query-variant");
    for (const t of qv) expect(t.calibratedP).toBeCloseTo(s.prior.find((x) => x.family === "query-variant")!.p / 2 / qv.length, 12);
    for (const t of g.tickets) expect(t.p).toBe(t.calibratedP);
  });

  it("drops tickets that name design-specific identifiers or break the schema, and says why", async () => {
    const s = setup();
    const tickets = fakeTickets();
    (tickets[6] as { title: string }).title = "Cache dueAt values";
    (tickets[7] as { story: string }).story = "Move the logic into src/query.js";
    const extra = [...tickets, { id: "F9", family: "not-a-family", title: "bad" }, ...(["new-consumer", "cross-cutting"] as const).map((family, i) => ({ ...(fakeTickets()[i] as object), id: `G${i}`, title: `another ${i}`, family }))];
    const f = await forecast({ ...s, model: spyModel([() => ({ tickets: extra })]) });
    expect(f.ok).toBe(true);
    const reasons = f.rejected.map((r) => r.reason).join("\n");
    expect(reasons).toContain("dueAt");
    expect(reasons).toContain("src/query.js");
    expect(reasons).toMatch(/schema/i);
    expect(f.tickets.some((t) => /dueAt|query\.js/.test(JSON.stringify(t)))).toBe(false);
    expect(f.tickets).toHaveLength(8);
  });

  it("asks once more, with feedback, when too few tickets or families survive; then gives up visibly", async () => {
    const s = setup();
    const one = fakeTickets().map((t) => ({ ...(t as object), family: "query-variant" }));
    const model = spyModel([() => ({ tickets: one }), () => ({ tickets: fakeTickets() })]);
    const f = await forecast({ ...s, model });
    expect(f.ok).toBe(true);
    expect(f.attempts).toBe(2);
    expect(model.calls[1]!.prompt).toMatch(/at least 4 families/i);
    const few = spyModel([() => ({ tickets: fakeTickets().slice(0, 3) })]);
    const g = await forecast({ ...s, model: few });
    expect(few.calls).toHaveLength(2);
    expect(g.ok).toBe(false);
    expect(g.reason).toMatch(/8/);
    const junk = await forecast({ ...s, model: { async complete() { return { text: "no json here", costUsd: 0 }; } } });
    expect(junk.ok).toBe(false);
  });

  it("warns when long-tail tickets are the majority", async () => {
    const s = setup();
    const f = await forecast({ ...s, model: spyModel(), calibrator: () => 0.05 });
    expect(f.tickets.every((t) => t.longTail)).toBe(true);
    expect(f.warnings.join("\n")).toMatch(/long-tail/i);
  });
});

describe("M3 cassette mode (brief 10)", () => {
  it("records on a miss, replays byte-identically, and never calls a model silently", async () => {
    const dir = join(tmp, "cassette");
    const live = spyModel();
    const rec = cassetteModel(dir, live);
    const a = await rec.complete({ system: "s", prompt: "p" });
    const replay = cassetteModel(dir);
    expect(await replay.complete({ system: "s", prompt: "p" })).toEqual(a);
    expect(live.calls).toHaveLength(1);
    await expect(replay.complete({ system: "s", prompt: "other" })).rejects.toBeInstanceOf(CassetteMissError);
    expect(readdirSync(dir).length).toBe(1);
  });
});

describe("M3 backtest: freezing and leakage (brief 5.4 step 2; M3: no leakage)", () => {
  let planted: { repo: string; shas: string[] };
  beforeAll(() => { planted = cycleRepo(join(tmp, "planted"), { atIndex: 112 }); }, 120_000);

  it("chooses cutoffs every 60 days over the last 2 years, each with a full horizon after it", () => {
    const c = cutoffs(planted.repo, { everyDays: 60, spanDays: 730, horizonDays: 180 });
    expect(c.length).toBeGreaterThanOrEqual(8);
    const head = Date.parse(git(planted.repo, ["log", "-1", "--format=%cI"]));
    for (let i = 0; i < c.length; i++) {
      const t = Date.parse(c[i]!.date);
      expect(t).toBeGreaterThanOrEqual(head - 730 * DAY);
      expect(t + 180 * DAY).toBeLessThanOrEqual(head);
      if (i > 0) expect(t - Date.parse(c[i - 1]!.date)).toBe(60 * DAY);
      const sd = Date.parse(git(planted.repo, ["log", "-1", "--format=%cI", c[i]!.sha]));
      expect(sd).toBeLessThanOrEqual(t);
      const next = git(planted.repo, ["rev-list", "--reverse", "--ancestry-path", `${c[i]!.sha}..HEAD`]).split("\n")[0];
      if (next) expect(Date.parse(git(planted.repo, ["log", "-1", "--format=%cI", next]))).toBeGreaterThan(t);
    }
  });

  it("a frozen repo holds only the cutoff's ancestors: no later commits, refs, tags, reflog or objects", () => {
    const sha = planted.shas[100]!;
    const dest = freezeAt(planted.repo, sha, join(tmp, "frozen-100"));
    expect(git(dest, ["rev-parse", "HEAD"])).toBe(sha);
    expect(git(dest, ["rev-list", "--all"]).split("\n").sort()).toEqual(git(planted.repo, ["rev-list", sha]).split("\n").sort());
    expect(git(dest, ["tag"])).toBe("");
    expect(git(dest, ["remote"])).toBe("");
    expect(git(dest, ["status", "--porcelain"])).toBe("");
    expect(everythingIn(dest)).not.toContain(MARKER);
    expect(everythingIn(dest)).not.toContain(planted.shas[101]!);
    // control: the source does contain the marker, so the check is not vacuous
    expect(everythingIn(planted.repo)).toContain(MARKER);
  });

  it("the planted future marker never reaches any forecaster input; the forecast is in the ledger before judging", async () => {
    const ledgerPath = join(tmp, "bt-leak.jsonl");
    const model = spyModel();
    const judge = exactJudge(ledgerPath);
    const r = await backtest({ repo: planted.repo, model, judge, horizons: [90, 180], everyDays: 60, spanDays: 730, workDir: join(tmp, "bt-leak"), ledgerPath });
    expect(model.calls.length).toBeGreaterThanOrEqual(r.cutoffs.length);
    for (const c of model.calls) {
      expect(c.system).not.toContain(MARKER);
      expect(c.prompt).not.toContain(MARKER);
    }
    for (const c of r.cutoffs) {
      expect(existsSync(c.frozenDir)).toBe(true);
      expect(everythingIn(c.frozenDir)).not.toContain(MARKER);
    }
    // The marker really was in the evaluated future (only the judge, after the forecast is frozen, may see it).
    expect(judge.seen.some((s) => s.includes(MARKER))).toBe(true);
    const events = readFileSync(ledgerPath, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
    expect(verifyLedger(ledgerPath).ok).toBe(true);
    const firstForecastLine = events.findIndex((e) => e.kind === "Forecast") + 1;
    expect(firstForecastLine).toBeGreaterThan(0);
    expect(Math.min(...judge.ledgerLinesAtCall)).toBeGreaterThanOrEqual(firstForecastLine);
    for (const c of r.cutoffs) {
      const fi = events.findIndex((e) => e.id === c.forecastLedgerId);
      expect(fi).toBeGreaterThanOrEqual(0);
      expect(events[fi].payload.cutoff).toBe(c.sha);
    }
  }, 120_000);
});

describe("M3 backtest: metrics with known answers", () => {
  let cyc: { repo: string; shas: string[] };
  let report: Awaited<ReturnType<typeof backtest>>;
  beforeAll(async () => {
    cyc = cycleRepo(join(tmp, "cycle"));
    report = await backtest({ repo: cyc.repo, model: spyModel(), judge: exactJudge(), horizons: [90, 180], everyDays: 60, spanDays: 730, workDir: join(tmp, "bt-cycle"), seed: 1 });
  }, 180_000);

  it("collects the real changes that touched the area in (T0, T0 + horizon]", () => {
    const c0 = report.cutoffs.find((c) => c.area.includes("src/list.js"))!;
    const real = realChanges(cyc.repo, c0.sha, c0.date, 90, c0.area);
    expect(real).toHaveLength(9); // 10 commits in the window; the export commit touches nothing in the area
    expect(new Set(real.map((x) => x.id)).size).toBe(9);
    for (const x of real) expect(x.id).toMatch(/^T-\d+$/);
    expect(realChanges(cyc.repo, c0.sha, c0.date, 180, c0.area)).toHaveLength(18);
  });

  it("semantic hit rate = strong matches / real changes, pooled over cutoffs, with a CI, per horizon (D5: 90 and 180)", () => {
    for (const hz of ["90", "180"] as const) {
      const m = report.horizons[hz]!;
      expect(m.semanticHitRate.estimate).toBeCloseTo(6 / 9, 12);
      expect(m.semanticHitRate.lo).toBeLessThanOrEqual(m.semanticHitRate.estimate);
      expect(m.semanticHitRate.hi).toBeGreaterThanOrEqual(m.semanticHitRate.estimate);
      expect(m.semanticHitRate.n).toBe(m.realChanges);
      expect(m.relatedRate.estimate).toBe(0);
    }
    expect(report.horizons["90"]!.realChanges * 2).toBe(report.horizons["180"]!.realChanges);
  });

  it("area top-3 (co-change) hit rate, conditional and overall (D6)", () => {
    const m = report.horizons["90"]!.areaTop3;
    // per window: 9 commits x 2 files whose partner is the top rule, plus 2 brand-new files with no rules
    expect(m.conditional.estimate).toBeCloseTo(1, 12);
    expect(m.overall.estimate).toBeCloseTo(0.9, 12);
    expect(m.overall.lo).toBeLessThanOrEqual(0.9);
  });

  it("reports Brier scores (raw prior, calibrated out of sample, base rate) and a reliability table", () => {
    const b = report.horizons["90"]!.brier;
    for (const k of ["raw", "calibrated", "baseRate"] as const) {
      expect(b[k].estimate).toBeGreaterThanOrEqual(0);
      expect(b[k].estimate).toBeLessThanOrEqual(1);
      expect(b[k].lo).toBeLessThanOrEqual(b[k].estimate);
      expect(b[k].hi).toBeGreaterThanOrEqual(b[k].estimate);
    }
    expect(b.calibratedCutoffs).toBeGreaterThan(0);
    expect(b.calibratedCutoffs).toBeLessThan(report.cutoffs.length); // the first cutoffs have nothing earlier to fit on
    const rel = report.horizons["90"]!.reliability;
    expect(rel.reduce((s, x) => s + x.count, 0)).toBe(b.pairs);
  });

  it("raises the low-confidence banner when a target is missed (semantic >= 50%, area top-3 >= 60%)", () => {
    expect(report.confidence).toBe("ok");
    expect(report.targets).toEqual({ semanticHitRate: 0.5, areaTop3: 0.6 });
  });

  it("raises it for a forecaster that never matches", async () => {
    const miss = spyModel([() => ({ tickets: fakeTickets().map((t, i) => ({ ...(t as object), title: `nothing like it ${i}` })) })]);
    const r = await backtest({ repo: cyc.repo, model: miss, judge: exactJudge(), horizons: [90], everyDays: 120, spanDays: 730, workDir: join(tmp, "bt-miss") });
    expect(r.horizons["90"]!.semanticHitRate.estimate).toBe(0);
    expect(r.confidence).toBe("low");
  }, 120_000);
});
