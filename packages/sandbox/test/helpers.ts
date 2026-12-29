import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const FUTURE_MARKER = "FORESIGHT-FUTURE-MARKER-7f3c";

export function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      HOME: cwd,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "Dev", GIT_AUTHOR_EMAIL: "dev@example.com",
      GIT_COMMITTER_NAME: "Dev", GIT_COMMITTER_EMAIL: "dev@example.com",
    },
  }).trim();
}

/** A source repo: base commit, then a later "future" commit carrying a marker. */
export function makeSourceRepo(dir: string, sourceFiles = 5): { repo: string; base: string; future: string } {
  const repo = join(dir, "source");
  mkdirSync(join(repo, "src"), { recursive: true });
  git(repo, "init", "-q", "-b", "main");
  writeFileSync(join(repo, "package.json"), JSON.stringify({ name: "demo", scripts: { test: "node test.js" } }));
  writeFileSync(join(repo, "test.js"), "process.exit(require('fs').existsSync('src/f0.js') ? 0 : 1)\n");
  writeFileSync(join(repo, ".gitignore"), "node_modules/\n");
  for (let i = 0; i < sourceFiles; i++) writeFileSync(join(repo, "src", `f${i}.js`), `module.exports = ${i};\n`);
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "PROJ-1 initial design");
  git(repo, "tag", "v1");
  const base = git(repo, "rev-parse", "HEAD");
  writeFileSync(join(repo, "src", "future.js"), `// ${FUTURE_MARKER}\n`);
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", `PROJ-2 ${FUTURE_MARKER} add reminders`);
  const future = git(repo, "rev-parse", "HEAD");
  git(repo, "remote", "add", "origin", "https://example.com/secret-org/repo.git");
  return { repo, base, future };
}
