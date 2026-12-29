import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runSandboxed, sandboxPolicy } from "../src/srt.ts";

let root: string, fork: string, other: string, oracle: string;
const hostOnline = (() => {
  try {
    execFileSync("curl", ["-sS", "-o", "/dev/null", "--max-time", "8", "https://registry.npmjs.org/"]);
    return true;
  } catch {
    return false;
  }
})();

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "foresight-srt-")));
  fork = join(root, "worlds", "a", "forks", "r1");
  other = join(root, "worlds", "b", "snapshot");
  oracle = join(fork, ".oracle");
  for (const d of [fork, other, oracle]) mkdirSync(d, { recursive: true });
  writeFileSync(join(other, "secret.txt"), "design B internals\n");
  writeFileSync(join(oracle, "f4.test.js"), "// oracle\n");
});
afterAll(() => rmSync(root, { recursive: true, force: true })); // only this suite's temp folder

const policy = () => sandboxPolicy({ worldsRoot: join(root, "worlds"), forkDir: fork, readOnly: [oracle] });

describe("sandbox network (M1 acceptance: curl fails)", () => {
  it("curl to an arbitrary host fails", async () => {
    const r = await runSandboxed(["curl", "-sS", "--max-time", "8", "https://example.com"], { policy: policy(), cwd: fork });
    expect(r.code).not.toBe(0);
  });

  it("git push fails, to a network remote and to a local repo outside the fork", async () => {
    const bare = join(root, "outside.git");
    execFileSync("git", ["init", "-q", "--bare", bare]);
    const script = [
      "set -e",
      "g() { git -c user.name=t -c user.email=t@example.invalid -c commit.gpgsign=false \"$@\"; }",
      "rm -rf repo && mkdir repo && cd repo && g init -q -b main && echo x > f && g add f && g commit -qm c",
      "g remote add net https://github.com/example/never.git && g remote add local \"$1\"",
      "if g push -q net main 2>/dev/null; then echo NET-PUSHED; fi",
      "if g push -q local main 2>/dev/null; then echo LOCAL-PUSHED; fi",
      "echo DONE",
    ].join("\n");
    const r = await runSandboxed(["/bin/sh", "-c", script, "sh", bare], {
      policy: policy(), cwd: fork, timeoutMs: 60_000, env: { GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0", HOME: fork },
    });
    expect(r.stdout, r.stderr).toContain("DONE");
    expect(r.stdout).not.toContain("NET-PUSHED");
    expect(r.stdout).not.toContain("LOCAL-PUSHED");
    expect(execFileSync("git", ["-C", bare, "for-each-ref"], { encoding: "utf8" })).toBe("");
  });

  it("a raw TCP connection that ignores the proxy also fails", async () => {
    const js = "require('net').connect(443,'93.184.215.14').on('connect',()=>process.exit(0)).on('error',()=>process.exit(3));setTimeout(()=>process.exit(4),5000)";
    const r = await runSandboxed([process.execPath, "-e", js], { policy: policy(), cwd: fork });
    expect(r.code).not.toBe(0);
  });

  it.skipIf(!hostOnline)("the package registry on the allow-list is reachable", async () => {
    const p = sandboxPolicy({ worldsRoot: join(root, "worlds"), forkDir: fork, allowedDomains: ["registry.npmjs.org"] });
    const r = await runSandboxed(["curl", "-sS", "-o", "/dev/null", "-w", "%{http_code}", "--max-time", "8", "https://registry.npmjs.org/"], { policy: p, cwd: fork });
    expect(r.stdout).toBe("200");
  });
});

describe("sandbox filesystem", () => {
  it("allows writes inside the fork", async () => {
    const r = await runSandboxed(["sh", "-c", "echo ok > inside.txt"], { policy: policy(), cwd: fork });
    expect(r.code).toBe(0);
    expect(readFileSync(join(fork, "inside.txt"), "utf8")).toBe("ok\n");
  });

  it("denies writes to another world", async () => {
    const r = await runSandboxed(["sh", "-c", `echo x > ${join(other, "w.txt")}`], { policy: policy(), cwd: fork });
    expect(r.code).not.toBe(0);
    expect(existsSync(join(other, "w.txt"))).toBe(false);
  });

  it("denies reads of another world", async () => {
    const r = await runSandboxed(["cat", join(other, "secret.txt")], { policy: policy(), cwd: fork });
    expect(r.code).not.toBe(0);
    expect(r.stdout).not.toContain("design B");
  });

  it("keeps the oracle folder read-only inside the fork", async () => {
    const r = await runSandboxed(["sh", "-c", "echo 'pass' > .oracle/f4.test.js"], { policy: policy(), cwd: fork });
    expect(r.code).not.toBe(0);
    expect(readFileSync(join(oracle, "f4.test.js"), "utf8")).toBe("// oracle\n");
  });

  it("denies reads of sensitive home folders", async () => {
    const r = await runSandboxed(["sh", "-c", "ls ~/.ssh ~/.aws ~/.claude >/dev/null 2>&1; echo $?"], { policy: policy(), cwd: fork });
    expect(r.stdout.trim()).not.toBe("0");
  });
});

describe("sandbox environment and limits", () => {
  it("does not pass Bedrock or AWS variables inside (D2)", async () => {
    const r = await runSandboxed(["sh", "-c", "env"], { policy: policy(), cwd: fork });
    expect(r.code).toBe(0);
    expect(r.stdout).not.toMatch(/CLAUDE_CODE_USE_BEDROCK|AWS_PROFILE|AWS_REGION|ANTHROPIC_DEFAULT/);
  });

  it("kills a command that exceeds its wall-time limit", async () => {
    const t0 = Date.now();
    const r = await runSandboxed(["sleep", "20"], { policy: policy(), cwd: fork, timeoutMs: 1500 });
    expect(r.timedOut).toBe(true);
    expect(Date.now() - t0).toBeLessThan(8000);
  });

  it("kills a command that exceeds its CPU-time limit", async () => {
    const r = await runSandboxed(["sh", "-c", "while :; do :; done"], { policy: policy(), cwd: fork, cpuSeconds: 1, timeoutMs: 15000 });
    expect(r.timedOut).toBe(false);
    expect(r.code).not.toBe(0);
  });
});
