// D4 measurement: fork methods on a 20,200-file world (200 source + 20,000 dependency files).
import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { buildWorld, forkWorld } from "../src/world.ts";
import { git, makeSourceRepo } from "./helpers.ts";

const dir = realpathSync(mkdtempSync(join(tmpdir(), "foresight-bench-")));
afterAll(() => rmSync(dir, { recursive: true, force: true }), 120_000); // only this suite's temp folder

const INSTALL = [process.execPath, "-e",
  "const fs=require('fs');for(let d=0;d<200;d++){const p='node_modules/pkg'+d;fs.mkdirSync(p,{recursive:true});for(let f=0;f<100;f++)fs.writeFileSync(p+'/f'+f+'.js','x')}"];

function time(fn: () => void): number {
  const t0 = performance.now();
  fn();
  return Math.round(performance.now() - t0);
}

describe.runIf(process.platform === "darwin")("fork method comparison (D4)", () => {
  it("measures shared-deps clone, full clone and git worktree", async () => {
    const src = makeSourceRepo(dir, 200);
    const w = await buildWorld({ repoPath: src.repo, baseCommit: src.base, name: "bench", root: join(dir, "worlds"), install: INSTALL });
    const rows: [string, number[]][] = [["source clone + shared node_modules (chosen)", []], ["full /bin/cp -c -R incl. node_modules", []], ["git worktree add (source only)", []]];
    for (let i = 0; i < 3; i++) {
      rows[0]![1].push(forkWorld(w, `chosen-${i}`).ms);
      rows[1]![1].push(time(() => { const r = spawnSync("/bin/cp", ["-c", "-R", w.snapshotDir, join(dir, `full-${i}`)]); expect(r.status).toBe(0); }));
      rows[2]![1].push(time(() => git(w.snapshotDir, "worktree", "add", "-q", "--detach", join(dir, `wt-${i}`))));
    }
    for (const [name, ms] of rows) console.log(`${name}: ${ms.join(", ")} ms`);
    expect(Math.max(...rows[0]![1])).toBeLessThan(5000);
  }, 300_000);
});
