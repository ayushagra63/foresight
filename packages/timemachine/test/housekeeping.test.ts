// Bot commits and bare version releases are not tickets: cutoffs skip them and backtests never count them
// as real changes (isHousekeeping).

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { isHousekeeping } from "@foresight/history";
import { cutoffs, realChanges } from "../src/index.ts";

const tmp = mkdtempSync(join(tmpdir(), "fs-housekeeping-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

function git(cwd: string, args: string[], env: Record<string, string> = {}): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: cwd, GIT_CONFIG_NOSYSTEM: "1", ...env } }).trim();
}

function commit(dir: string, iso: string, author: string, message: string, files: Record<string, string>): string {
  for (const [p, c] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), c);
  }
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", message], {
    GIT_AUTHOR_NAME: author, GIT_AUTHOR_EMAIL: "a@example.com", GIT_AUTHOR_DATE: iso,
    GIT_COMMITTER_NAME: author, GIT_COMMITTER_EMAIL: "a@example.com", GIT_COMMITTER_DATE: iso,
  });
  return git(dir, ["rev-parse", "HEAD"]);
}

describe("isHousekeeping", () => {
  it("flags bot authors and version-only subjects, and nothing a person wrote", () => {
    for (const author of ["dependabot[bot]", "renovate[bot]", "github-actions[bot]", "dependabot-preview"]) {
      expect(isHousekeeping({ author, subject: "Bump eslint from 8.1.0 to 8.2.0 (#12)" })).toBe(true);
    }
    for (const subject of ["4.7.8", "v2.0.7", "Release 8.3.3", "chore(release): v1.2.3", "v3.0.0-beta.1"]) {
      expect(isHousekeeping({ author: "Dev", subject })).toBe(true);
    }
    for (const subject of ["Fix release dates in changelog (#2523)", "Bump version check to node 20", "fix: 1.2.3 parser edge case", "Add --version flag"]) {
      expect(isHousekeeping({ author: "Dev", subject })).toBe(false);
    }
    expect(isHousekeeping({ author: "Robot Builder", subject: "Add retries" })).toBe(false);
  });
});

describe("backtest ignores housekeeping", () => {
  const repo = join(tmp, "repo");
  mkdirSync(repo);
  git(repo, ["init", "-q", "--initial-branch=main"]);
  const day = (n: number) => new Date(Date.UTC(2026, 0, 1) + n * 86_400_000).toISOString();
  for (let i = 0; i < 6; i++) commit(repo, day(i), "Dev", `Seed ${i}`, { [`src/s${i}.js`]: `${i}\n` });
  const work = commit(repo, day(10), "Dev", "Add owner filter (#1)", { "src/list.js": "filter\n", "package.json": "{}\n" });
  commit(repo, day(11), "dependabot[bot]", "Bump eslint from 8.1.0 to 8.2.0 (#2)", { "package.json": '{"v":1}\n' });
  commit(repo, day(12), "Dev", "1.4.0", { "package.json": '{"v":2}\n', "src/list.js": "filter v\n" });
  const human = commit(repo, day(30), "Dev", "Sort the list by name (#3)", { "src/list.js": "filter sort\n", "package.json": '{"v":3}\n' });
  commit(repo, day(31), "renovate[bot]", "chore(deps): update vitest (#4)", { "package.json": '{"v":4}\n' });
  commit(repo, day(200), "Dev", "Late (#5)", { "src/late.js": "x\n" });

  it("a cutoff lands on the last human commit before its date", () => {
    // Cutoff dates run from HEAD - span; put the first one just after the bot and release commits.
    const head = Date.parse(day(200));
    const span = Math.round((head - Date.parse(day(13))) / 86_400_000);
    const cs = cutoffs(repo, { spanDays: span, everyDays: 1000, horizonDays: 90 });
    expect(cs).toHaveLength(1);
    expect(cs[0]!.sha).toBe(work);
  });

  it("real changes leave out bot commits and version releases", () => {
    const real = realChanges(repo, work, day(10), 90, ["package.json", "src/list.js"]);
    expect(real.map((r) => r.commits)).toEqual([[human]]);
  });
});
