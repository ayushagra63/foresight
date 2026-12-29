// World manager (brief 4.2, decision D4).
//
// buildWorld: export the base commit, check the export is exact, apply the
// option patch, neutralize history (one commit, neutral author, message and
// date; no tags, remotes or reflog), install dependencies and run the smoke
// check inside the sandbox, then record the snapshot.
//
// forkWorld: clone the snapshot's source for one run (APFS clonefile on
// macOS via `cp -c`, reflinks on Linux) and symlink the snapshot's
// node_modules in, so dependencies are shared and never copied (D4). The
// sandbox policy keeps them read-only.
//
// Known limit: only a top-level node_modules is shared; nested workspace
// node_modules folders are cloned with the source.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { appendEvent } from "@foresight/core";
import { NPM_REGISTRY, runSandboxed, sandboxPolicy, type SandboxPolicy } from "./srt.ts";

export interface World {
  name: string;
  /** <root>/<name>: world metadata, snapshot and forks. */
  dir: string;
  snapshotDir: string;
  forksDir: string;
  baseCommit: string;
  head: string;
  treeHash: string;
  patchSha256?: string;
  builtAt: string;
}

export interface BuildOptions {
  repoPath: string;
  baseCommit: string;
  patch?: string;
  name: string;
  /** Folder that holds all worlds. */
  root: string;
  /** Dependency install command, run in the sandbox with the registry allow-listed. */
  install?: string[];
  /** Build and test command; must exit 0 or the world is not usable. */
  smoke?: string[];
  allowedDomains?: string[];
  ledgerPath?: string;
  timeoutMs?: number;
}

const NEUTRAL = {
  GIT_AUTHOR_NAME: "world", GIT_AUTHOR_EMAIL: "world@foresight.invalid", GIT_AUTHOR_DATE: "2000-01-01T00:00:00Z",
  GIT_COMMITTER_NAME: "world", GIT_COMMITTER_EMAIL: "world@foresight.invalid", GIT_COMMITTER_DATE: "2000-01-01T00:00:00Z",
};

function git(cwd: string, args: string[], input?: string): string {
  const r = spawnSync("git", ["-c", "core.logAllRefUpdates=false", ...args], {
    cwd,
    input,
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: cwd, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", ...NEUTRAL },
  });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.stderr.trim()}`);
  return r.stdout.trim();
}

function tail(s: string, n = 2000): string {
  return s.length > n ? "..." + s.slice(-n) : s;
}

export async function buildWorld(o: BuildOptions): Promise<World> {
  const dir = join(o.root, o.name);
  if (existsSync(dir)) throw new Error(`buildWorld: ${dir} exists`);
  const snapshotDir = join(dir, "snapshot"), forksDir = join(dir, "forks");
  mkdirSync(snapshotDir, { recursive: true });
  mkdirSync(forksDir);

  // 1. Clean export of the base commit only: no history, refs or objects come along.
  const base = git(o.repoPath, ["rev-parse", "--verify", `${o.baseCommit}^{commit}`]);
  const baseTree = git(o.repoPath, ["rev-parse", `${base}^{tree}`]);
  const ex = spawnSync("/bin/sh", ["-c", 'git -C "$1" archive --format=tar "$2" | tar -x -f - -C "$3"', "sh", o.repoPath, base, snapshotDir], { encoding: "utf8" });
  if (ex.status !== 0) throw new Error(`buildWorld: export failed: ${ex.stderr}`);

  // 3 (before 2). Neutral repository; prove the export is byte-exact against the base tree.
  git(snapshotDir, ["init", "-q", "-b", "main"]);
  git(snapshotDir, ["add", "-A"]);
  const exported = git(snapshotDir, ["write-tree"]);
  if (exported !== baseTree) throw new Error(`buildWorld: export tree ${exported} != base tree ${baseTree} (export-ignore or export-subst attributes?)`);

  // 2. Apply the option patch.
  let patchSha256: string | undefined;
  if (o.patch !== undefined) {
    patchSha256 = createHash("sha256").update(o.patch).digest("hex");
    writeFileSync(join(dir, "patch.diff"), o.patch);
    git(snapshotDir, ["apply", "--index", "--whitespace=nowarn", join(dir, "patch.diff")]);
  }
  git(snapshotDir, ["commit", "-q", "--no-verify", "-m", "world"]);

  const buildPolicy = (domains: string[]): SandboxPolicy =>
    sandboxPolicy({ worldsRoot: o.root, forkDir: snapshotDir, allowedDomains: domains });
  const timeoutMs = o.timeoutMs ?? 15 * 60_000;

  // 4. Dependencies, with only the registry reachable.
  if (o.install) {
    const r = await runSandboxed(o.install, { policy: buildPolicy(o.allowedDomains ?? NPM_REGISTRY), cwd: snapshotDir, timeoutMs, env: { TMPDIR: snapshotDir } });
    if (r.code !== 0) throw new Error(`buildWorld ${o.name}: install failed (exit ${r.code}${r.timedOut ? ", timed out" : ""}):\n${tail(r.stderr || r.stdout)}`);
  }

  // 5. Smoke check, no network.
  if (o.smoke) {
    const r = await runSandboxed(o.smoke, { policy: buildPolicy([]), cwd: snapshotDir, timeoutMs, env: { TMPDIR: snapshotDir } });
    if (r.code !== 0) throw new Error(`buildWorld ${o.name}: smoke check failed (exit ${r.code}${r.timedOut ? ", timed out" : ""}):\n${tail(r.stderr || r.stdout)}`);
  }

  // 6. Snapshot record.
  const world: World = {
    name: o.name, dir, snapshotDir, forksDir, baseCommit: base,
    head: git(snapshotDir, ["rev-parse", "HEAD"]), treeHash: git(snapshotDir, ["rev-parse", "HEAD^{tree}"]),
    ...(patchSha256 ? { patchSha256 } : {}), builtAt: new Date().toISOString(),
  };
  writeFileSync(join(dir, "world.json"), JSON.stringify(world, null, 2) + "\n");
  if (o.ledgerPath) {
    appendEvent(o.ledgerPath, { kind: "world.build", payload: { name: world.name, baseCommit: base, head: world.head, treeHash: world.treeHash, patchSha256: patchSha256 ?? null, install: !!o.install, smoke: !!o.smoke } });
  }
  return world;
}

export interface Fork {
  dir: string;
  ms: number;
  method: string;
  /** Source files cloned (shared dependencies not counted). */
  files: number;
}

function countFiles(d: string): number {
  let n = 0;
  for (const e of readdirSync(d, { withFileTypes: true })) {
    if (e.isDirectory()) n += countFiles(join(d, e.name));
    else n++;
  }
  return n;
}

export function forkWorld(world: World, runId: string, opts: { ledgerPath?: string } = {}): Fork {
  if (!/^[A-Za-z0-9._-]+$/.test(runId)) throw new Error(`forkWorld: bad run id ${runId}`);
  const dir = join(world.forksDir, runId);
  if (existsSync(dir)) throw new Error(`forkWorld: ${dir} exists`);
  const entries = readdirSync(world.snapshotDir).filter((e) => e !== "node_modules");
  const mac = process.platform === "darwin";
  const method = mac ? "cp -c (APFS clonefile) + shared node_modules" : "cp --reflink=auto + shared node_modules";
  const t0 = performance.now();
  mkdirSync(dir);
  if (entries.length > 0) {
    // /bin/cp on purpose: GNU cp is first on PATH on this Mac and lacks -c (D4).
    const args = mac ? ["-c", "-R", ...entries.map((e) => join(world.snapshotDir, e)), dir] : ["-a", "--reflink=auto", ...entries.map((e) => join(world.snapshotDir, e)), dir];
    const r = spawnSync(mac ? "/bin/cp" : "cp", args, { encoding: "utf8" });
    if (r.status !== 0) throw new Error(`forkWorld: clone failed: ${r.stderr}`);
  }
  const deps = join(world.snapshotDir, "node_modules");
  if (existsSync(deps)) symlinkSync(deps, join(dir, "node_modules"), "dir");
  // The clone gets new mtimes and inodes, so the copied index is stat-dirty and
  // `git apply --index` would refuse ("does not match index"). Found at M2.
  if (existsSync(join(dir, ".git"))) git(dir, ["update-index", "-q", "--refresh"]);
  const ms = Math.round(performance.now() - t0);
  const fork: Fork = { dir, ms, method, files: countFiles(dir) };
  if (opts.ledgerPath) appendEvent(opts.ledgerPath, { kind: "world.fork", payload: { world: world.name, runId, ms, method, files: fork.files } });
  return fork;
}

/** The policy for an agent run in a fork: its fork writable, shared deps readable, oracles read-only. */
export function forkPolicy(world: World, fork: Fork, o: { oracleDir?: string; allowedDomains?: string[] } = {}): SandboxPolicy {
  return sandboxPolicy({
    worldsRoot: dirname(world.dir),
    forkDir: fork.dir,
    extraRead: [join(world.snapshotDir, "node_modules")],
    readOnly: o.oracleDir ? [o.oracleDir] : [],
    allowedDomains: o.allowedDomains ?? [],
  });
}

/** Deletes a world and every fork in it. Deletion is RED in IdeaToProd, so it needs an explicit confirm and is logged. */
export function removeWorld(world: World, opts: { confirm: true; ledgerPath?: string }): void {
  if (opts.confirm !== true) throw new Error("removeWorld: needs { confirm: true }");
  rmSync(world.dir, { recursive: true, force: true });
  if (opts.ledgerPath) appendEvent(opts.ledgerPath, { kind: "world.remove", payload: { name: world.name, dir: world.dir } });
}
