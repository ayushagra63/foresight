#!/usr/bin/env node
// Leak scan (D19): nothing about the developer's machine setup or employer may enter this public repo.
//
// Built-in patterns are generic (cloud resource names, access keys, tokens, private keys). Private
// patterns, such as names that must never appear, live OUTSIDE the repo, one regular expression per line, in
// $FORESIGHT_LEAK_PATTERNS or ~/.config/foresight/leak-patterns, so the scan never publishes what it hunts for.
//
//   node scripts/leak-scan.mjs              files that would be committed (tracked + untracked, not ignored)
//   node scripts/leak-scan.mjs --staged     the staged versions (pre-commit hook)
//   node scripts/leak-scan.mjs --message F  a commit message file (commit-msg hook)
//   node scripts/leak-scan.mjs --history    every commit: messages, author and committer, every file version (pre-push hook)
// Options: --repo DIR. Exit 0 clean, 1 findings, 2 usage error.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

// Built from pieces so this file does not match itself.
const BUILTIN = [
  ["cloud resource name", "ar" + "n:aws[a-z-]*:[a-z0-9-]*:[a-z0-9-]*:\\d{12}"],
  ["cloud account id in a resource path", "\\b\\d{12}:(role|user|assumed-role|inference-profile)/"],
  ["cloud access key id", "\\b(AK" + "IA|AS" + "IA)[0-9A-Z]{16}\\b"],
  ["Anthropic API key", "sk-" + "ant-[A-Za-z0-9_-]{24,}"],
  ["GitHub token", "\\bgh[pousr]" + "_[A-Za-z0-9]{30,}"],
  ["private key", "-----BEGIN [A-Z ]*PRIVATE" + " KEY-----"],
];

function args(argv) {
  const o = { mode: "files", repo: process.cwd(), message: undefined };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--staged") o.mode = "staged";
    else if (a === "--history") o.mode = "history";
    else if (a === "--message") { o.mode = "message"; o.message = argv[++i]; }
    else if (a === "--repo") o.repo = argv[++i];
    else { process.stderr.write(`leak-scan: unknown argument ${a}\n`); process.exit(2); }
  }
  return o;
}

export function loadPatterns(env = process.env) {
  const file = env.FORESIGHT_LEAK_PATTERNS ?? join(homedir(), ".config/foresight/leak-patterns");
  const pats = BUILTIN.map(([name, src]) => ({ name, re: new RegExp(src) }));
  if (file && existsSync(file)) {
    readFileSync(file, "utf8").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"))
      .forEach((src, i) => pats.push({ name: `private pattern #${i + 1}`, re: new RegExp(src, "i") }));
  }
  return { pats, privateFile: file && existsSync(file) ? file : null };
}

const git = (repo, a, opts = {}) => execFileSync("git", ["-c", "core.quotePath=false", ...a], { cwd: repo, encoding: "utf8", maxBuffer: 1 << 30, ...opts });

function* sources(o) {
  if (o.mode === "message") {
    yield { where: "commit message", text: readFileSync(o.message, "utf8") };
    return;
  }
  if (o.mode === "files" || o.mode === "staged") {
    const list = o.mode === "files"
      ? git(o.repo, ["ls-files", "-z", "-co", "--exclude-standard"]).split("\0").filter(Boolean)
      : git(o.repo, ["diff", "--cached", "--name-only", "-z", "--diff-filter=ACMR"]).split("\0").filter(Boolean);
    for (const p of list) {
      yield { where: `path ${p}`, text: p };
      if (o.mode === "files") {
        const f = join(o.repo, p);
        if (existsSync(f)) yield { where: p, text: readFileSync(f, "latin1") };
      } else {
        yield { where: `${p} (staged)`, text: git(o.repo, ["show", `:${p}`], { encoding: "latin1" }) };
      }
    }
    return;
  }
  const has = git(o.repo, ["rev-parse", "--verify", "-q", "HEAD"], { stdio: ["ignore", "pipe", "ignore"] }).trim();
  if (!has) return;
  for (const line of git(o.repo, ["log", "--all", "--format=%H%x1f%an <%ae>%x1f%cn <%ce>%x1f%B%x1e"]).split("\x1e")) {
    const [sha, a, c, body] = line.trim().split("\x1f");
    if (!sha) continue;
    yield { where: `commit ${sha.slice(0, 7)} author/committer`, text: `${a}\n${c}` };
    yield { where: `commit ${sha.slice(0, 7)} message`, text: body ?? "" };
  }
  const objs = git(o.repo, ["rev-list", "--all", "--objects"]).split("\n").filter(Boolean);
  for (const row of objs) {
    const sp = row.indexOf(" ");
    if (sp < 0) continue;
    const oid = row.slice(0, sp), path = row.slice(sp + 1);
    yield { where: `path ${path}`, text: path };
    if (git(o.repo, ["cat-file", "-t", oid]).trim() === "blob") yield { where: `${path} @${oid.slice(0, 7)}`, text: git(o.repo, ["cat-file", "blob", oid], { encoding: "latin1" }) };
  }
}

export function scan(o, env = process.env) {
  const { pats, privateFile } = loadPatterns(env);
  const findings = [];
  for (const s of sources(o)) {
    for (const p of pats) {
      if (!p.re.test(s.text)) continue;
      const lines = s.text.split("\n");
      const n = lines.findIndex((l) => p.re.test(l));
      findings.push(`${s.where}${n >= 0 ? `:${n + 1}` : ""}: ${p.name}`);
    }
  }
  return { findings, privateFile };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const o = args(process.argv.slice(2));
  const { findings, privateFile } = scan(o);
  if (!privateFile) process.stderr.write("leak-scan: warning: no private pattern file; only generic patterns were checked\n");
  if (findings.length) {
    process.stderr.write(`LEAK SCAN FAILED (${findings.length}):\n${[...new Set(findings)].map((f) => `  ${f}`).join("\n")}\n`);
    process.exit(1);
  }
  process.stdout.write(`leak-scan: clean (${o.mode}${privateFile ? ", private patterns included" : ""})\n`);
}
