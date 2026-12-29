// The leak scan (D19) catches what it must, in every mode, and the repo itself is clean.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCAN = join(ROOT, "scripts/leak-scan.mjs");
const tmp = mkdtempSync(join(tmpdir(), "fs-leak-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const ENV = { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: tmp, GIT_CONFIG_NOSYSTEM: "1" };
const SECRET_WORD = "zq" + "xvendorname";
const patterns = join(tmp, "patterns");
writeFileSync(patterns, `# private\n${SECRET_WORD}\n`);

function run(repo: string, ...a: string[]) {
  return spawnSync(process.execPath, [SCAN, "--repo", repo, ...a], { encoding: "utf8", env: { ...ENV, FORESIGHT_LEAK_PATTERNS: patterns } });
}
function repoWith(name: string, files: Record<string, string>, message = "init", email = "dev@example.com"): string {
  const r = join(tmp, name);
  execFileSync("git", ["init", "-q", r], { env: ENV });
  for (const [p, c] of Object.entries(files)) writeFileSync(join(r, p), c);
  execFileSync("git", ["add", "-A"], { cwd: r, env: ENV });
  execFileSync("git", ["commit", "-q", "-m", message], { cwd: r, env: { ...ENV, GIT_AUTHOR_NAME: "D", GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: "D", GIT_COMMITTER_EMAIL: email } });
  return r;
}

describe("leak-scan", () => {
  it("passes a clean repo and flags each built-in kind", () => {
    expect(run(repoWith("clean", { "a.txt": "hello\n" })).status).toBe(0);
    const leaks: Record<string, string> = {
      arn: "ar" + "n:aws:bedrock:us-east-1:" + "123456789012" + ":inference-profile/x",
      key: "AK" + "IA" + "ABCDEFGHIJKLMNOP",
      ant: "sk-" + "ant-" + "a".repeat(30),
      pem: "-----BEGIN RSA PRIVATE" + " KEY-----",
    };
    for (const [k, v] of Object.entries(leaks)) {
      const r = run(repoWith(`leak-${k}`, { "f.txt": `x\n${v}\n` }));
      expect(r.status, k).toBe(1);
      expect(r.stderr).toContain("f.txt:2");
    }
  });

  it("uses private patterns from outside the repo, in files, paths, messages, identities and history", () => {
    expect(run(repoWith("p-file", { "f.txt": `made at ${SECRET_WORD.toUpperCase()}\n` })).status).toBe(1);
    expect(run(repoWith("p-path", { [`${SECRET_WORD}.md`]: "x\n" })).status).toBe(1);
    const msg = repoWith("p-msg", { "f.txt": "x\n" }, `fix for ${SECRET_WORD}`);
    expect(run(msg).status).toBe(0); // the working tree is clean...
    expect(run(msg, "--history").status).toBe(1); // ...but history is not
    expect(run(repoWith("p-id", { "f.txt": "x\n" }, "init", `me@${SECRET_WORD}.com`), "--history").status).toBe(1);
    const mf = join(tmp, "msg.txt");
    writeFileSync(mf, `about ${SECRET_WORD}\n`);
    expect(run(tmp, "--message", mf).status).toBe(1);
  });

  it("finds this repository clean with the generic patterns", () => {
    const r = spawnSync(process.execPath, [SCAN, "--repo", ROOT], { encoding: "utf8", env: { ...ENV, FORESIGHT_LEAK_PATTERNS: join(tmp, "none") } });
    expect(r.stderr + r.stdout).toContain("clean");
    expect(r.status).toBe(0);
  });
});
