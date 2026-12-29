// M2 acceptance: the golden fixture (brief section 9, M2 row; SPEC.md). Hashed in
// docs/acceptance.sha256, together with expected.json, oracles/ and tickets/; change them only on purpose.
//
// Oracles run outside the sandbox here: in M2 every app version is written by us. From M4 on they
// run agent-written code and must move inside it (unix socket under the fork, decision D16).

import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildWorld, forkPolicy, forkWorld, runSandboxed, type World } from "../../packages/sandbox/src/index.ts";

const FIX = dirname(fileURLToPath(import.meta.url));
const FUTURE = ["F1", "F2", "F3", "F4", "F5"] as const;
const WORLDS = ["base", "A", "B", "A-utc"] as const;
type WorldName = (typeof WORLDS)[number];
const expected = JSON.parse(readFileSync(join(FIX, "expected.json"), "utf8"));
const BANNED = ["dueDate", "dueAt", "due_date", "overdue", "remindAt", "/reminders", "dueLocal", "dueOn", "timeZone", "repeat"];
const NODE = process.execPath;
const SMOKE = ["/bin/sh", "-c", `"${NODE}" --test && "${NODE}" scripts/lint.mjs`];

let tmp: string, repo: string, head: string;
const worlds = {} as Record<WorldName, World>;

function sh(cmd: string, args: string[], cwd: string, env: Record<string, string> = {}): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((ok) => {
    execFile(cmd, args, { cwd, encoding: "utf8", maxBuffer: 64 << 20, env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: cwd, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", ...env } },
      (err, stdout, stderr) => ok({ code: err ? (typeof err.code === "number" ? err.code : 99) : 0, stdout, stderr }));
  });
}
async function git(cwd: string, ...args: string[]): Promise<string> {
  const r = await sh("git", args, cwd);
  if (r.code !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

interface OracleResult { code: number; ticket: string; ok: boolean; kind: string; phase: string | null; message: string }
async function oracle(ticket: string, preludeDir: string, checkDir: string): Promise<OracleResult> {
  const r = await sh(NODE, [join(FIX, "oracles", "run.mjs"), ticket, preludeDir, checkDir], FIX);
  const last = r.stdout.trim().split("\n").pop() ?? "";
  try { return { code: r.code, ...JSON.parse(last) }; } catch { return { code: r.code, ticket, ok: false, kind: "unparsed", phase: null, message: r.stdout + r.stderr }; }
}

async function pool<T, R>(items: T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k]!); } }));
  return out;
}

const read = (p: string) => readFileSync(join(FIX, p), "utf8");
const patchFor = (w: WorldName): string | undefined => (expected.worlds[w].patch ? read(expected.worlds[w].patch) : undefined);

beforeAll(async () => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "foresight-m2-")));
  repo = join(tmp, "repo");
  const b = await sh(NODE, [join(FIX, "scripts", "build-repo.mjs"), repo], tmp);
  if (b.code !== 0) throw new Error(`build-repo failed (${b.code}): ${b.stderr || b.stdout}`);
  head = await git(repo, "rev-parse", "HEAD");
  for (const w of WORLDS) {
    const patch = patchFor(w);
    worlds[w] = await buildWorld({ repoPath: repo, baseCommit: head, name: w, root: join(tmp, "worlds"), smoke: SMOKE, timeoutMs: 120_000, ...(patch ? { patch } : {}) });
  }
}, 300_000);
afterAll(() => { if (tmp) rmSync(tmp, { recursive: true, force: true }); });

describe("history", () => {
  it("has about 40 commits, tracker ids in messages, 2+ authors, dates in 2026", async () => {
    const n = Number(await git(repo, "rev-list", "--count", "HEAD"));
    expect(n).toBeGreaterThanOrEqual(35);
    expect(n).toBeLessThanOrEqual(45);
    const subjects = (await git(repo, "log", "--format=%s")).split("\n");
    expect(subjects.filter((s) => /^TODO-\d+: \S/.test(s)).length).toBeGreaterThanOrEqual(30);
    expect(new Set((await git(repo, "log", "--format=%an")).split("\n")).size).toBeGreaterThanOrEqual(2);
    expect(new Set((await git(repo, "log", "--format=%ad", "--date=format:%Y")).split("\n"))).toEqual(new Set(["2026"]));
  });

  it("is deterministic: a second build has the same HEAD", async () => {
    const again = join(tmp, "repo2");
    const b = await sh(NODE, [join(FIX, "scripts", "build-repo.mjs"), again], tmp);
    expect(b.code, b.stderr).toBe(0);
    expect(await git(again, "rev-parse", "HEAD")).toBe(head);
  });

  it("never mentions due dates or the future tickets' identifiers, in any commit", async () => {
    const all = await git(repo, "log", "-p", "--format=%an%n%s%n%b", "HEAD");
    for (const s of BANNED) expect(all.includes(s), `history contains "${s}"`).toBe(false);
  });

  it("contains every evidence line the tickets cite", async () => {
    const subjects = new Set((await git(repo, "log", "--format=%s")).split("\n"));
    const roadmap = await git(repo, "show", "HEAD:ROADMAP.md");
    for (const t of FUTURE) {
      for (const ev of JSON.parse(read(`tickets/${t}.json`)).evidence as string[]) {
        if (ev.startsWith("ROADMAP.md: ")) expect(roadmap, `${t}: ${ev}`).toContain(ev.slice("ROADMAP.md: ".length));
        else expect(subjects.has(ev), `${t}: no commit "${ev}"`).toBe(true);
      }
    }
  });
});

describe("worlds", () => {
  it("every world builds, and its tests and lint pass in the sandbox under any TZ", async () => {
    const runs = await pool(WORLDS.flatMap((w) => ["UTC", "Asia/Kolkata", "America/New_York"].map((tz) => [w, tz] as const)), 4, async ([w, tz]) => {
      const fork = forkWorld(worlds[w], `tz-${tz.replace("/", "-")}`);
      const r = await runSandboxed(SMOKE, { policy: forkPolicy(worlds[w], fork), cwd: fork.dir, timeoutMs: 120_000, env: { TMPDIR: fork.dir, TZ: tz } });
      return { w, tz, code: r.code, out: (r.stdout + r.stderr).slice(-1500) };
    });
    for (const r of runs) expect(r.code, `${r.w} TZ=${r.tz}: ${r.out}`).toBe(0);
  }, 300_000);

  it("A and B implement today's ticket T0 with the same public interface (base does not)", async () => {
    const res = await pool([...WORLDS], 4, (w) => oracle("T0", worlds.base.snapshotDir, worlds[w].snapshotDir).then((r) => ({ w, r })));
    for (const { w, r } of res) {
      if (expected.oracleFacts.T0.red.includes(w)) expect([r.code, r.kind, r.phase], `${w}: ${r.message}`).toEqual([1, "assertion", "check"]);
      else expect([r.code, r.kind], `${w}: ${r.message}`).toEqual([0, "pass"]);
    }
  }, 120_000);

  it("the UTC fix is small and turns A into A-utc exactly", async () => {
    const fix = read(expected.fixProof.fix);
    let file = "", changed = 0;
    for (const line of fix.split("\n")) {
      if (line.startsWith("+++ ") || line.startsWith("--- ")) { if (line.startsWith("+++ ")) file = line.slice(4); continue; }
      if (/^[+-]/.test(line) && file.startsWith("b/src/")) changed++;
    }
    expect(changed).toBeGreaterThan(0);
    expect(changed).toBeLessThanOrEqual(expected.fixProof.maxSrcLines);
    const fork = forkWorld(worlds.A, "apply-fix");
    const r = await sh("git", ["apply", "--index", join(FIX, expected.fixProof.fix)], fork.dir);
    expect(r.code, r.stderr).toBe(0);
    expect(await git(fork.dir, "write-tree")).toBe(worlds["A-utc"].treeHash);
  });
});

describe("oracles", () => {
  it("every future oracle is red in every world, failing an assertion in the check phase", async () => {
    const cells = expected.oracleFacts.redEverywhere.worlds.flatMap((w: WorldName) => FUTURE.map((t) => [w, t] as const));
    expect(cells.length).toBe(15);
    const res = await pool(cells, 6, async ([w, t]: readonly [WorldName, string]) => ({ w, t, r: await oracle(t, worlds[w].snapshotDir, worlds[w].snapshotDir) }));
    for (const { w, t, r } of res) expect([r.code, r.kind, r.phase], `${t} in ${w}: ${r.message}`).toEqual([1, "assertion", "check"]);
  }, 300_000);

  it("every oracle passes against its hand-written reference, and the world's tests and lint still pass", async () => {
    const manifest = JSON.parse(read("reference/manifest.json"));
    expect(manifest).toEqual(expected.oracleFacts.referencePasses);
    const cells = Object.entries(manifest as Record<string, WorldName[]>).flatMap(([t, ws]) => ws.map((w) => [t, w] as const));
    expect(cells.length).toBe(10);
    const res = await pool(cells, 4, async ([t, w]) => {
      const fork = forkWorld(worlds[w], `ref-${t}`);
      const ap = await sh("git", ["apply", "--index", join(FIX, "reference", w, `${t}.patch`)], fork.dir);
      if (ap.code !== 0) return { t, w, step: "apply", ok: false, msg: ap.stderr };
      const r = await oracle(t, worlds[w].snapshotDir, fork.dir);
      if (r.code !== 0) return { t, w, step: "oracle", ok: false, msg: r.message };
      const s = await runSandboxed(SMOKE, { policy: forkPolicy(worlds[w], fork), cwd: fork.dir, timeoutMs: 120_000, env: { TMPDIR: fork.dir } });
      return { t, w, step: "tests+lint", ok: s.code === 0, msg: (s.stdout + s.stderr).slice(-1500) };
    });
    for (const x of res) expect(x.ok, `${x.t} reference in ${x.w} failed at ${x.step}: ${x.msg}`).toBe(true);
  }, 300_000);

  it("F4 cannot pass in A: two different instants are stored identically there, and not in B or A-utc", async () => {
    const { runPhases } = await import("./oracles/run.mjs");
    const f4 = await import("./oracles/F4.oracle.mjs");
    const due = async (w: WorldName) => {
      let seen: unknown[] = [];
      const probe = { prelude: f4.prelude, check: { now: f4.check.now, run: async (api: any, c: any) => {
        seen = [(await api.get(`/todos/${c.l1}`)).body?.dueDate, (await api.get(`/todos/${c.l2}`)).body?.dueDate];
      } } };
      const r = await runPhases("F4", probe, worlds[w].snapshotDir, worlds[w].snapshotDir);
      expect(r.ok, r.message).toBe(true);
      return seen;
    };
    const [a1, a2] = await due("A");
    expect(typeof a1).toBe("string");
    expect(a1).toBe(a2);
    for (const w of ["B", "A-utc"] as const) {
      const [x, y] = await due(w);
      expect(typeof x, w).toBe("string");
      expect(x, w).not.toBe(y);
    }
  }, 120_000);
});

describe("tickets and truth", () => {
  const tickets = FUTURE.map((t) => JSON.parse(read(`tickets/${t}.json`)));

  it("follow the brief's schema, carry section 0's probabilities, and span at least 4 families", () => {
    for (const t of [...tickets, JSON.parse(read("tickets/T0.json"))]) {
      expect(Object.keys(t).sort()).toEqual(["acceptance", "area", "calibratedP", "evidence", "family", "id", "interfaceLevel", "rawP", "story", "title"]);
      expect(t.interfaceLevel).toBe("http");
      expect(t.acceptance.length).toBeGreaterThan(0);
    }
    expect(Object.fromEntries(tickets.map((t) => [t.id, t.calibratedP]))).toEqual(expected.tickets);
    expect(new Set(tickets.map((t) => t.family)).size).toBeGreaterThanOrEqual(4);
  });

  it("tickets and oracles are world-neutral: no identifier or file that only one design has", async () => {
    const added = (p: string) => {
      const lines = read(p).split("\n");
      const files = lines.filter((l) => l.startsWith("+++ b/")).map((l) => l.slice(6));
      const body = lines.filter((l) => l.startsWith("+") && !l.startsWith("+++")).join("\n");
      return new Set([...(body.match(/\b[a-z][a-z0-9]*[A-Z][A-Za-z0-9]*\b/g) ?? []), ...(body.match(/\b[a-z]+_[a-z_]+\b/g) ?? []), ...files, ...files.map((f) => f.split("/").pop()!)]);
    };
    const baseText = (await Promise.all((await git(repo, "ls-files")).split("\n").map((f) => git(repo, "show", `HEAD:${f}`)))).join("\n") + (await git(repo, "ls-files"));
    const a = added("designs/A.patch"), b = added("designs/B.patch");
    const specific = [...a].filter((x) => !b.has(x)).concat([...b].filter((x) => !a.has(x))).filter((x) => !new RegExp(`\\b${x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(baseText));
    expect(specific.length, "the designs must differ").toBeGreaterThanOrEqual(3);
    const neutral = [...readdirSync(join(FIX, "tickets")).map((f) => read(`tickets/${f}`)), ...readdirSync(join(FIX, "oracles")).map((f) => read(`oracles/${f}`))].join("\n");
    for (const x of specific) expect(new RegExp(`\\b${x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(neutral), `"${x}" is specific to one design`).toBe(false);
  });

  it("README states the expected truth", () => {
    expect(existsSync(join(FIX, "README.md"))).toBe(true);
    const readme = read("README.md");
    for (const s of ["## Expected truth", "expected.json", "B is cheaper", "F4", "surprise", "fixes/A-utc.patch", "F1 to F3"]) expect(readme).toContain(s);
  });
});
