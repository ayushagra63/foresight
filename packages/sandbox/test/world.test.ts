import { existsSync, lstatSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { verifyLedger } from "@foresight/core";
import { buildWorld, forkWorld, removeWorld, type World } from "../src/world.ts";
import { FUTURE_MARKER, git, makeSourceRepo } from "./helpers.ts";

let dir: string, src: ReturnType<typeof makeSourceRepo>, world: World, ledger: string;
const PATCH = `diff --git a/src/f1.js b/src/f1.js
--- a/src/f1.js
+++ b/src/f1.js
@@ -1 +1 @@
-module.exports = 1;
+module.exports = { dueDate: Date.UTC(2027, 0, 1) };
`;
// Simulates "install from a shared cache": 20,000 files under node_modules.
const INSTALL = [process.execPath, "-e",
  "const fs=require('fs');for(let d=0;d<200;d++){const p='node_modules/pkg'+d;fs.mkdirSync(p,{recursive:true});for(let f=0;f<100;f++)fs.writeFileSync(p+'/f'+f+'.js','x')}"];

beforeAll(async () => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "foresight-world-")));
  src = makeSourceRepo(dir, 200);
  ledger = join(dir, "ledger.jsonl");
  world = await buildWorld({
    repoPath: src.repo, baseCommit: src.base, patch: PATCH, name: "design-b",
    root: join(dir, "worlds"), install: INSTALL, smoke: ["node", "test.js"], ledgerPath: ledger,
  });
}, 120_000);
afterAll(() => rmSync(dir, { recursive: true, force: true })); // only this suite's temp folder

describe("buildWorld", () => {
  it("applies the patch on top of the base commit", () => {
    expect(readFileSync(join(world.snapshotDir, "src/f1.js"), "utf8")).toContain("dueDate");
  });

  it("neutralizes history: one commit, neutral message, no tags, remotes or reflog", () => {
    const s = world.snapshotDir;
    expect(git(s, "rev-list", "--all", "--count")).toBe("1");
    expect(git(s, "log", "--format=%s%n%an <%ae>%n%ad")).toBe("world\nworld <world@foresight.invalid>\nSat Jan 1 00:00:00 2000 +0000");
    expect(git(s, "tag")).toBe("");
    expect(git(s, "remote")).toBe("");
    expect(existsSync(join(s, ".git", "logs"))).toBe(false);
    expect(existsSync(join(s, ".git", "ORIG_HEAD"))).toBe(false);
  });

  it("leaks nothing from after the base commit (planted marker test)", () => {
    const s = world.snapshotDir;
    const all = git(s, "cat-file", "--batch-all-objects", "--batch");
    expect(all).not.toContain(FUTURE_MARKER);
    expect(all).not.toContain("PROJ-1");
    expect(all).not.toContain("secret-org");
    expect(existsSync(join(s, "src", "future.js"))).toBe(false);
    expect(() => git(s, "cat-file", "-e", src.future)).toThrow();
  });

  it("two worlds built from the same tree are indistinguishable", async () => {
    const twin = await buildWorld({ repoPath: src.repo, baseCommit: src.base, patch: PATCH, name: "design-b2", root: join(dir, "worlds") });
    expect(git(twin.snapshotDir, "rev-parse", "HEAD")).toBe(git(world.snapshotDir, "rev-parse", "HEAD"));
  });

  it("records a world.build ledger event", () => {
    expect(verifyLedger(ledger)).toMatchObject({ ok: true });
    const ev = readFileSync(ledger, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(ev.some((e) => e.kind === "world.build" && e.payload.name === "design-b")).toBe(true);
  });

  it("stops and reports when the smoke check fails", async () => {
    await expect(buildWorld({ repoPath: src.repo, baseCommit: src.base, name: "broken", root: join(dir, "worlds"), smoke: ["node", "-e", "process.exit(7)"] }))
      .rejects.toThrow(/smoke check failed/);
  });
});

describe("forkWorld (M1 acceptance: < 5 s)", () => {
  it("forks a 20,200-file world in under 5 seconds", () => {
    const f = forkWorld(world, "run-1", { ledgerPath: ledger });
    console.log(`fork of ${f.files} source files + shared deps: ${f.ms} ms (method ${f.method})`);
    expect(f.ms).toBeLessThan(5000);
    expect(readFileSync(join(f.dir, "src/f1.js"), "utf8")).toContain("dueDate");
    expect(lstatSync(join(f.dir, "node_modules")).isSymbolicLink()).toBe(true);
    expect(readlinkSync(join(f.dir, "node_modules"))).toBe(join(world.snapshotDir, "node_modules"));
    expect(existsSync(join(f.dir, "node_modules", "pkg199", "f99.js"))).toBe(true);
  });

  it("forks are independent copies of the source", () => {
    const a = forkWorld(world, "run-2"), b = forkWorld(world, "run-3");
    writeFileSync(join(a.dir, "src/f0.js"), "changed\n");
    expect(readFileSync(join(b.dir, "src/f0.js"), "utf8")).toBe("module.exports = 0;\n");
    expect(readFileSync(join(world.snapshotDir, "src/f0.js"), "utf8")).toBe("module.exports = 0;\n");
  });

  it("refuses to reuse a run id", () => {
    expect(() => forkWorld(world, "run-1")).toThrow(/exists/);
  });

  it("a fork's git index is fresh, so git apply --index works in it (bug found at M2)", () => {
    const f = forkWorld(world, "run-apply");
    const patch = "diff --git a/src/f2.js b/src/f2.js\n--- a/src/f2.js\n+++ b/src/f2.js\n@@ -1 +1 @@\n-module.exports = 2;\n+module.exports = 22;\n";
    writeFileSync(join(dir, "fork.diff"), patch);
    expect(() => git(f.dir, "apply", "--index", join(dir, "fork.diff"))).not.toThrow();
    expect(git(f.dir, "diff", "--cached", "--name-only")).toBe("src/f2.js");
  });
});

describe("removeWorld", () => {
  it("requires explicit confirmation and logs the deletion", async () => {
    const w = await buildWorld({ repoPath: src.repo, baseCommit: src.base, name: "temp", root: join(dir, "worlds") });
    expect(() => removeWorld(w, { confirm: false as unknown as true, ledgerPath: ledger })).toThrow(/confirm/);
    expect(existsSync(w.dir)).toBe(true);
    removeWorld(w, { confirm: true, ledgerPath: ledger });
    expect(existsSync(w.dir)).toBe(false);
    expect(readFileSync(ledger, "utf8")).toContain('"world.remove"');
  });
});
