// Runs commands inside Anthropic's sandbox-runtime (`srt`): Seatbelt on macOS,
// bubblewrap on Linux (D3). Network is denied unless a domain is allow-listed;
// writes are limited to the fork; other worlds and sensitive home folders are
// unreadable; read-only paths (oracles) are write-denied even inside the fork.
//
// Facts checked by hand on 2026-12-26 (srt 0.0.84) and pinned by tests:
// - srt refuses an incomplete config (network.deniedDomains is required)
//   instead of falling back to defaults, so a typo fails closed.
// - srt passes the host environment through, including CLAUDE_CODE_USE_BEDROCK
//   and AWS_PROFILE, so every call here starts srt with childEnv() (D2).

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { childEnv } from "@foresight/core";

const require = createRequire(import.meta.url);
const SRT_CLI = join(dirname(require.resolve("@anthropic-ai/sandbox-runtime")), "cli.js");

/** Home-relative paths no sandboxed command may read. */
const SENSITIVE_HOME = [".ssh", ".aws", ".claude", ".config", ".foresight", ".gnupg", ".kube", ".docker", ".npmrc", ".netrc", "Library/Keychains"];

export const NPM_REGISTRY = ["registry.npmjs.org"];

export interface SandboxPolicy {
  network: { allowedDomains: string[]; deniedDomains: string[] };
  filesystem: { denyRead: string[]; allowRead: string[]; allowWrite: string[]; denyWrite: string[] };
}

export interface PolicyInput {
  /** Folder holding every world; unreadable except for the paths re-allowed below. */
  worldsRoot: string;
  /** The one folder the command may write. */
  forkDir: string;
  /** Paths inside forkDir that stay read-only (oracles). */
  readOnly?: string[];
  /** Extra readable paths under worldsRoot (the world's shared dependencies). */
  extraRead?: string[];
  /** Network allow-list; empty means no network at all. */
  allowedDomains?: string[];
}

export function sandboxPolicy(p: PolicyInput): SandboxPolicy {
  const home = homedir();
  return {
    network: { allowedDomains: p.allowedDomains ?? [], deniedDomains: [] },
    filesystem: {
      denyRead: [p.worldsRoot, ...SENSITIVE_HOME.map((s) => join(home, s))],
      allowRead: [p.forkDir, ...(p.extraRead ?? [])],
      allowWrite: [p.forkDir],
      denyWrite: p.readOnly ?? [],
    },
  };
}

export interface RunOptions {
  policy: SandboxPolicy;
  cwd: string;
  /** Wall-clock limit; the whole process group is killed when it passes. */
  timeoutMs?: number;
  /** CPU-time limit via `ulimit -t`. */
  cpuSeconds?: number;
  /** Extra environment on top of childEnv()'s allow-list. */
  env?: Record<string, string>;
  /** Max bytes kept per output stream. */
  maxOutput?: number;
}

export interface RunResult {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  wallMs: number;
  timedOut: boolean;
}

function policyFile(policy: SandboxPolicy): string {
  const json = JSON.stringify(policy);
  const path = join(tmpdir(), `foresight-srt-${createHash("sha256").update(json).digest("hex").slice(0, 16)}.json`);
  if (!existsSync(path)) writeFileSync(path, json, { mode: 0o600 });
  return path;
}

export function runSandboxed(argv: string[], opts: RunOptions): Promise<RunResult> {
  if (argv.length === 0) throw new Error("runSandboxed: empty command");
  const limited = opts.cpuSeconds !== undefined
    ? ["/bin/sh", "-c", 'ulimit -t "$0" && exec "$@"', String(opts.cpuSeconds), ...argv]
    : argv;
  // Extras go to the sandboxed command only. srt itself keeps the default
  // TMPDIR: it creates a unix socket there, and macOS caps socket paths at
  // 104 bytes, which a deep world path exceeds.
  const extras = Object.entries(childEnv(opts.env ?? {}, {})).map(([k, v]) => `${k}=${v}`);
  const cmd = extras.length > 0 ? ["/usr/bin/env", ...extras, ...limited] : limited;
  const max = opts.maxOutput ?? 8 * 1024 * 1024;
  const t0 = Date.now();
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SRT_CLI, "--settings", policyFile(opts.policy), "--", ...cmd], {
      cwd: opts.cwd,
      env: childEnv({}),
      detached: true, // own process group, so a timeout kills every descendant
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "", stderr = "", timedOut = false;
    child.stdout.on("data", (b: Buffer) => { if (stdout.length < max) stdout += b.toString("utf8"); });
    child.stderr.on("data", (b: Buffer) => { if (stderr.length < max) stderr += b.toString("utf8"); });
    const timer = opts.timeoutMs === undefined ? undefined : setTimeout(() => {
      timedOut = true;
      try { process.kill(-child.pid!, "SIGKILL"); } catch { /* already gone */ }
    }, opts.timeoutMs);
    child.on("error", (e) => { if (timer) clearTimeout(timer); reject(e); });
    child.on("close", (code, signal) => {
      if (timer) clearTimeout(timer);
      resolve({ code, signal, stdout, stderr, wallMs: Date.now() - t0, timedOut });
    });
  });
}
