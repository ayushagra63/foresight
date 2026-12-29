// M3 acceptance: history mining (brief 5.3, D6). Hashed in docs/acceptance.sha256;
// change it only on purpose, then re-hash.
//
// Runs on the golden fixture's repository (fixtures/todo-app, 40 commits, HEAD 8961606) and on small
// synthetic repositories whose right answers are known by construction.

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { verifyLedger } from "@foresight/core";
import {
  AreaProfileSchema,
  FAMILIES,
  areaProfile,
  changedFiles,
  classifyFamily,
  familyPrior,
  mineHistory,
  recordAreaProfile,
  type History,
} from "../src/index.ts";

const FIX = join(dirname(fileURLToPath(import.meta.url)), "../../../fixtures/todo-app");
const tmp = mkdtempSync(join(tmpdir(), "fs-m3-history-"));
const repo = join(tmp, "todo");
let h: History;

function git(cwd: string, args: string[], env: Record<string, string> = {}): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: cwd, GIT_CONFIG_NOSYSTEM: "1", ...env },
  }).trim();
}

/** A repo whose commits are given as [isoDate, subject, {path: content}]. */
function synthRepo(dir: string, commits: [string, string, Record<string, string>][]): string {
  mkdirSync(dir, { recursive: true });
  git(dir, ["init", "-q", "-b", "main"]);
  for (const [date, subject, files] of commits) {
    for (const [p, c] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, p)), { recursive: true });
      writeFileSync(join(dir, p), c);
    }
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-q", "-m", subject], {
      GIT_AUTHOR_NAME: "Dev", GIT_AUTHOR_EMAIL: "dev@example.com", GIT_AUTHOR_DATE: date,
      GIT_COMMITTER_NAME: "Dev", GIT_COMMITTER_EMAIL: "dev@example.com", GIT_COMMITTER_DATE: date,
    });
  }
  return dir;
}

beforeAll(() => {
  execFileSync(process.execPath, [join(FIX, "scripts/build-repo.mjs"), repo], { stdio: "pipe" });
  h = mineHistory(repo);
}, 120_000);
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe("M3 history: the fixture's log", () => {
  it("reads every commit at HEAD, with tracker ids and authors", () => {
    expect(h.head.startsWith("8961606")).toBe(true);
    expect(h.commits).toHaveLength(40);
    expect(h.commits.filter((c) => c.tickets.length > 0)).toHaveLength(37);
    expect(new Set(h.commits.map((c) => c.author)).size).toBe(3);
    const t27 = h.commits.find((c) => c.subject.startsWith("TODO-27:"))!;
    expect(t27.tickets).toEqual(["TODO-27"]);
    expect(t27.body).toContain("Berlin");
    expect(h.commits.find((c) => c.subject.startsWith("refactor:"))!.tickets).toEqual([]);
  });

  it("is deterministic and only sees ancestors of the revision it is given", () => {
    expect(mineHistory(repo)).toEqual(h);
    const t20 = h.commits.find((c) => c.subject.startsWith("TODO-20:"))!;
    const older = mineHistory(repo, { rev: t20.sha });
    expect(older.head).toBe(t20.sha);
    expect(older.commits).toHaveLength(21); // the Initial commit plus TODO-1 to TODO-20: exactly the ancestors
    expect(older.commits.every((c) => c.date <= t20.date)).toBe(true);
    expect(older.roadmap).toEqual([]); // ROADMAP.md arrives with TODO-32
  });

  it("computes per-file signals: change count, churn, size, hotspot, authors, tickets", () => {
    const f = h.files["src/routes/todos.js"]!;
    expect(f.commits).toBe(17);
    expect(f.churn).toBeGreaterThan(0);
    expect(f.size).toBe(readFileSync(join(repo, "src/routes/todos.js"), "utf8").split("\n").filter((l, i, a) => i < a.length - 1 || l !== "").length);
    expect(f.hotspot).toBe(f.commits * f.size);
    expect(f.authors.length).toBeGreaterThanOrEqual(2);
    expect(f.tickets).toEqual(expect.arrayContaining(["TODO-7", "TODO-22", "TODO-30"]));
    const nonTest = Object.values(h.files).filter((x) => !x.isTest).sort((a, b) => b.hotspot - a.hotspot);
    expect(nonTest[0]!.path).toBe("src/routes/todos.js");
    expect(h.files["test/list.test.js"]!.isTest).toBe(true);
  });

  it("mines co-change rules with support >= 3 and confidence >= 0.3 (D6 defaults)", () => {
    expect(h.rules.length).toBeGreaterThan(0);
    for (const r of h.rules) {
      expect(r.support).toBeGreaterThanOrEqual(3);
      expect(r.confidence).toBeGreaterThanOrEqual(0.3);
      expect(r.confidence).toBeLessThanOrEqual(1);
    }
    const rule = (a: string, b: string) => h.rules.find((r) => r.from === a && r.to === b);
    expect(rule("src/routes/todos.js", "test/list.test.js")?.support).toBe(9);
    expect(rule("test/list.test.js", "src/routes/todos.js")?.support).toBe(9);
    expect(rule("src/validate.js", "test/validate.test.js")?.support).toBe(6);
    // Pairs that co-changed fewer than 3 times are not rules.
    expect(h.rules.some((r) => r.from === "src/clock.js" || r.to === "src/clock.js")).toBe(false);
    // Unweighted, confidence is support / changes of the antecedent: 9 / 17.
    const flat = mineHistory(repo, { halfLifeDays: Infinity });
    expect(flat.rules.find((r) => r.from === "src/routes/todos.js" && r.to === "test/list.test.js")!.confidence).toBeCloseTo(9 / 17, 12);
    // Stricter thresholds only remove rules.
    const strict = mineHistory(repo, { minSupport: 6, minConfidence: 0.5 });
    expect(strict.rules.length).toBeLessThan(h.rules.length);
    for (const r of strict.rules) expect(r.support).toBeGreaterThanOrEqual(6);
  });

  it("reads the roadmap at the revision (explicit future, brief 5.3)", () => {
    const items = h.roadmap.map((r) => r.text);
    for (const s of [/International launch \(Q3 2027\)/, /Mobile notifications/, /Recurring chores/]) {
      expect(items.some((t) => s.test(t)), String(s)).toBe(true);
    }
    expect(h.roadmap.every((r) => r.source === "ROADMAP.md")).toBe(true);
  });
});

describe("M3 history: work families", () => {
  it("classifies the fixture's anchor commits", () => {
    const fam = (prefix: string) => {
      const c = h.commits.find((x) => x.subject.startsWith(prefix))!;
      expect(c.family).toBe(classifyFamily(c.subject, c.body));
      return c.family;
    };
    expect(fam("TODO-7:")).toBe("query-variant");
    expect(fam("TODO-14:")).toBe("query-variant");
    expect(fam("TODO-22:")).toBe("query-variant");
    expect(fam("TODO-23:")).toBe("query-variant");
    expect(fam("TODO-12:")).toBe("extend-entity");
    expect(fam("TODO-16:")).toBe("extend-entity");
    expect(fam("TODO-27:")).toBe("cross-cutting");
    expect(fam("TODO-15:")).toBe("rule-change");
    expect(fam("TODO-25:")).toBe("rule-change");
    expect(fam("refactor:")).toBe("refactor");
    for (const c of h.commits) expect(FAMILIES).toContain(c.family);
  });

  it("knows the brief's eight families, plus 'other' for the rest", () => {
    expect([...FAMILIES].sort()).toEqual(
      ["bugfix-class", "cross-cutting", "extend-entity", "new-consumer", "other", "query-variant", "refactor", "rule-change", "scale-perf"].sort(),
    );
    expect(classifyFamily("Fix crash when the list is empty", "")).toBe("bugfix-class");
    expect(classifyFamily("Speed up listing with an index", "")).toBe("scale-perf");
    expect(classifyFamily("Add a webhook client for Slack", "")).toBe("new-consumer");
    expect(classifyFamily("Translate error messages (i18n)", "")).toBe("cross-cutting");
  });
});

describe("M3 history: AreaProfile and the statistical prior", () => {
  const scopeOf = () => {
    const a = changedFiles(readFileSync(join(FIX, "designs/A.patch"), "utf8"));
    const b = changedFiles(readFileSync(join(FIX, "designs/B.patch"), "utf8"));
    expect(a).toEqual(expect.arrayContaining(["src/routes/todos.js", "src/validate.js"]));
    expect(b).toEqual(expect.arrayContaining(["src/query.js", "src/dates.js"]));
    return [...new Set([...a, ...b])];
  };

  it("builds the area from the changed files plus their co-change neighborhood", () => {
    const p = areaProfile(h, scopeOf());
    expect(p.scope).toEqual(expect.arrayContaining(["src/routes/todos.js", "src/validate.js", "src/query.js"]));
    const n = p.neighbors.map((x) => x.path);
    expect(n).toEqual(expect.arrayContaining(["test/list.test.js", "test/validate.test.js"]));
    for (const x of p.neighbors) {
      expect(p.scope).not.toContain(x.path);
      expect(p.scope).toContain(x.via);
      expect(x.confidence).toBeGreaterThanOrEqual(0.3);
    }
    expect(p.tickets).toEqual(expect.arrayContaining(["TODO-7", "TODO-14", "TODO-22"]));
    expect(p.newFiles).toEqual(expect.arrayContaining(["src/query.js", "src/dates.js"]));
    // query-variant is the family seen most in this area
    const top = Object.entries(p.familyCounts).sort((x, y) => y[1] - x[1])[0]![0];
    expect(top).toBe("query-variant");
    expect(p.roadmap.length).toBeGreaterThanOrEqual(3);
    expect(() => AreaProfileSchema.parse(p)).not.toThrow();
  });

  it("gives each family a base rate for the area; query-variant first; longer horizons are likelier", () => {
    const p = areaProfile(h, scopeOf());
    const pr90 = familyPrior(h, p, { horizonDays: 90 });
    const pr180 = familyPrior(h, p, { horizonDays: 180 });
    expect(pr90.map((x) => x.family).sort()).toEqual([...FAMILIES].sort());
    expect(pr90[0]!.family).toBe("query-variant");
    for (let i = 1; i < pr90.length; i++) expect(pr90[i - 1]!.p).toBeGreaterThanOrEqual(pr90[i]!.p);
    for (const x of pr90) {
      expect(x.p).toBeGreaterThan(0); // smoothed: unseen families are long-tail, not impossible
      expect(x.p).toBeLessThan(1);
      expect(x.area).toBe(p.area);
      const y = pr180.find((z) => z.family === x.family)!;
      expect(y.p).toBeGreaterThanOrEqual(x.p);
    }
    const unseen = pr90.find((x) => x.family === "scale-perf")!;
    expect(unseen.observed).toBe(0);
    expect(unseen.p).toBeLessThan(0.1);
    expect(pr90.find((x) => x.family === "cross-cutting")!.observed).toBeGreaterThanOrEqual(1);
  });

  it("records the AreaProfile as a verifiable ledger event", () => {
    const ledger = join(tmp, "ledger.jsonl");
    const ev = recordAreaProfile(ledger, areaProfile(h, scopeOf()));
    expect(ev.kind).toBe("AreaProfile");
    expect(verifyLedger(ledger)).toEqual({ ok: true, count: 1 });
    const line = JSON.parse(readFileSync(ledger, "utf8").trim());
    expect(AreaProfileSchema.parse(line.payload).head).toBe(h.head);
  });
});

describe("M3 history: recency weighting (brief 5.3: recent commits weigh more)", () => {
  it("prefers the recent partner when raw counts tie", () => {
    const d = (day: number) => new Date(Date.UTC(2026, 0, 1) + day * 86_400_000).toISOString();
    const commits: [string, string, Record<string, string>][] = [];
    // a.js changed with old.js 4 times early in the year, with new.js 4 times late in the year.
    for (let i = 0; i < 4; i++) commits.push([d(10 + i * 7), `old pairing ${i}`, { "a.js": `old ${i}\n`, "old.js": `${i}\n` }]);
    for (let i = 0; i < 4; i++) commits.push([d(300 + i * 7), `new pairing ${i}`, { "a.js": `new ${i}\n`, "new.js": `${i}\n` }]);
    const r = synthRepo(join(tmp, "recency"), commits);
    const hh = mineHistory(r, { halfLifeDays: 90 });
    const toOld = hh.rules.find((x) => x.from === "a.js" && x.to === "old.js");
    const toNew = hh.rules.find((x) => x.from === "a.js" && x.to === "new.js")!;
    expect(toNew.support).toBe(4);
    expect(toNew.confidence).toBeGreaterThan(0.8);
    // old.js's weight decays below the 0.3 floor, or at least far below new.js
    expect(toOld === undefined || toOld.confidence < toNew.confidence / 4).toBe(true);
  });

  it("drops commits older than the window (default 365 days)", () => {
    const d = (day: number) => new Date(Date.UTC(2025, 0, 1) + day * 86_400_000).toISOString();
    const commits: [string, string, Record<string, string>][] = [];
    for (let i = 0; i < 5; i++) commits.push([d(i), `ancient ${i}`, { "x.js": `${i}\n`, "y.js": `${i}\n` }]);
    commits.push([d(600), "recent", { "z.js": "1\n" }]);
    const hh = mineHistory(synthRepo(join(tmp, "window"), commits));
    expect(hh.commits.map((c) => c.subject)).toEqual(["recent"]);
    expect(hh.rules).toEqual([]);
    expect(mineHistory(join(tmp, "window"), { windowDays: 1000 }).commits).toHaveLength(6);
  });
});
