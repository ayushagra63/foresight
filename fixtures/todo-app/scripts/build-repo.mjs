#!/usr/bin/env node
// Replays history/*.patch into a new git repository:  node build-repo.mjs <dest>
// The result is byte-identical on every run: authors and dates come from the
// patches, the committer is fixed and dated like the author, and the user's
// git configuration is ignored.

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HISTORY = join(dirname(fileURLToPath(import.meta.url)), "..", "history");
const dest = process.argv[2];
if (!dest) {
  console.error("usage: build-repo.mjs <dest>");
  process.exit(2);
}
const repo = resolve(dest);
if (existsSync(repo)) {
  console.error(`build-repo: ${repo} already exists`);
  process.exit(1);
}

const env = {
  PATH: process.env.PATH ?? "/usr/bin:/bin",
  HOME: repo,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_COMMITTER_NAME: "todo-app history",
  GIT_COMMITTER_EMAIL: "history@example.com",
};

function git(...args) {
  const r = spawnSync("git", ["-c", "commit.gpgsign=false", "-c", "core.autocrlf=false", ...args], { cwd: repo, env, encoding: "utf8" });
  if (r.status !== 0) {
    console.error(`build-repo: git ${args.slice(0, 3).join(" ")} failed:\n${r.stderr}${r.stdout}`);
    process.exit(1);
  }
  return r.stdout.trim();
}

const patches = readdirSync(HISTORY).filter((f) => /^\d{4}-.*\.patch$/.test(f)).sort();
if (patches.length === 0) {
  console.error(`build-repo: no patches in ${HISTORY}`);
  process.exit(1);
}
mkdirSync(repo, { recursive: true });
git("init", "-q", "-b", "main");
git("am", "-q", "--keep", "--committer-date-is-author-date", "--whitespace=nowarn", ...patches.map((f) => join(HISTORY, f)));

const count = Number(git("rev-list", "--count", "HEAD"));
if (count !== patches.length) {
  console.error(`build-repo: expected ${patches.length} commits, got ${count}`);
  process.exit(1);
}
console.log(`${count} commits, HEAD ${git("rev-parse", "HEAD")}`);
