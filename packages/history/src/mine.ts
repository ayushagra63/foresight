// Git mining (brief 5.3, D6): commits with numstat, per-file signals, recency-weighted co-change rules,
// tracker ids and the roadmap, all as of one revision. Only the revision's ancestors are read, so mining a
// frozen backtest repo cannot see the future. Deterministic: no wall-clock time is used.

import { execFileSync } from "node:child_process";
import { classifyFamily, type Family } from "./families.ts";

export interface MineOptions {
  /** Revision to mine as of (default HEAD). */
  rev?: string;
  /** Only commits within this many days before the revision's commit date (default 365). */
  windowDays?: number;
  /** Recency half-life for co-change weights and prior rates (default 90; Infinity = unweighted). */
  halfLifeDays?: number;
  /** Co-change rule thresholds (D6 defaults: support 3, confidence 0.3). */
  minSupport?: number;
  minConfidence?: number;
  /** Commits touching more files than this are ignored for co-change (bulk edits). Default 30. */
  maxFilesPerCommit?: number;
}

export interface FileChange { path: string; added: number; deleted: number }

export interface CommitInfo {
  sha: string;
  /** Committer date, ISO 8601. */
  date: string;
  author: string;
  subject: string;
  body: string;
  tickets: string[];
  files: FileChange[];
  family: Family;
  /** Recency weight 2^(-age / halfLife) relative to the mined revision. */
  weight: number;
}

export interface FileSignals {
  path: string;
  commits: number;
  churn: number;
  /** Lines at the revision (0 if the file no longer exists). */
  size: number;
  hotspot: number;
  authors: string[];
  tickets: string[];
  isTest: boolean;
  lastChanged: string;
}

export interface CoChangeRule {
  from: string;
  to: string;
  /** Commits that changed both (raw count). */
  support: number;
  /** Recency-weighted P(to changes | from changes). */
  confidence: number;
}

export interface RoadmapItem { text: string; source: string }

export interface History {
  head: string;
  asOf: string;
  windowDays: number;
  /** null when unweighted (Infinity). */
  halfLifeDays: number | null;
  minSupport: number;
  minConfidence: number;
  /** Newest first. */
  commits: CommitInfo[];
  files: Record<string, FileSignals>;
  rules: CoChangeRule[];
  roadmap: RoadmapItem[];
  /** Every path in the revision's tree. */
  tree: string[];
}

const DAY = 86_400_000;
const TEST_PATH = /(^|\/)(test|tests|__tests__|spec|specs)\/|\.(test|spec)\.[A-Za-z0-9]+$|_test\.[A-Za-z0-9]+$/;
const TICKET = /\b([A-Z][A-Z0-9]*-\d+)\b/g;
const HASH_TICKET = /(?:^|[\s(])#(\d+)\b/g;
const NOT_TICKETS = new Set(["UTF", "ISO", "SHA", "RFC", "HTTP", "TLS", "SSL", "ES", "ECMA", "MD", "UTC", "GMT", "IPV", "X", "Y", "Z", "V"]);

const BOT_AUTHOR = /\[bot\]$|^(?:dependabot|renovate|greenkeeper|github-actions)\b/i;
const VERSION_ONLY = /^(?:chore\(release\):?\s*|release:?\s+|version\s+)?v?\d+\.\d+\.\d+\S*$/i;

/** Bot commits and bare version releases: nobody files a ticket for these, so backtests leave them out. */
export function isHousekeeping(c: { author: string; subject: string }): boolean {
  return BOT_AUTHOR.test(c.author.trim()) || VERSION_ONLY.test(c.subject.trim());
}

export function isTestPath(p: string): boolean {
  return TEST_PATH.test(p);
}

export function git(cwd: string, args: string[], input?: string): string {
  return execFileSync("git", ["-c", "core.quotePath=false", ...args], {
    cwd,
    encoding: "utf8",
    maxBuffer: 256 << 20,
    input,
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: cwd, GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0", LANG: "C" },
  });
}

export function ticketsIn(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(TICKET)) if (!NOT_TICKETS.has(m[1]!.split("-")[0]!)) out.add(m[1]!);
  for (const m of text.matchAll(HASH_TICKET)) out.add(`#${m[1]}`);
  return [...out].sort(compareIds);
}

function compareIds(a: string, b: string): number {
  return a.localeCompare(b, "en", { numeric: true });
}

function countLines(s: string): number {
  if (s === "") return 0;
  let n = 0;
  for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) === 10) n++;
  return s.endsWith("\n") ? n : n + 1;
}

/** Commits for `git log <revs>` (no merges), with tracker ids and families; weight is 1. Newest first. */
export function readCommits(repo: string, revs: string[]): CommitInfo[] {
  return readLog(repo, revs).map((c) => ({ ...c, tickets: ticketsIn(`${c.subject}\n${c.body}`), family: classifyFamily(c.subject, c.body), weight: 1 }));
}

function readLog(repo: string, rev: string | string[]): Omit<CommitInfo, "family" | "weight" | "tickets">[] {
  const RS = "\x1e", US = "\x1f";
  const raw = git(repo, ["log", ...(Array.isArray(rev) ? rev : [rev]), "--no-merges", "--no-renames", "--numstat", `--format=${RS}%H${US}%aN${US}%cI${US}%s${US}%b${US}`, "--"]);
  const out: Omit<CommitInfo, "family" | "weight" | "tickets">[] = [];
  for (const rec of raw.split(RS)) {
    if (!rec.trim()) continue;
    const parts = rec.split(US);
    const [sha, author, date, subject, body] = parts as [string, string, string, string, string];
    const files: FileChange[] = [];
    for (const line of (parts[5] ?? "").split("\n")) {
      const m = /^(-|\d+)\t(-|\d+)\t(.+)$/.exec(line);
      if (m) files.push({ path: m[3]!, added: m[1] === "-" ? 0 : Number(m[1]), deleted: m[2] === "-" ? 0 : Number(m[2]) });
    }
    out.push({ sha, author, date: new Date(date).toISOString(), subject, body: body.trim(), files });
  }
  return out;
}

function lineCounts(repo: string, rev: string, paths: Set<string>): { tree: string[]; sizes: Map<string, number> } {
  const ls = git(repo, ["ls-tree", "-r", "-z", rev]).split("\0").filter(Boolean);
  const tree: string[] = [];
  const blobs: [string, string][] = [];
  for (const e of ls) {
    const tab = e.indexOf("\t");
    const [, type, oid] = e.slice(0, tab).split(" ") as [string, string, string];
    const path = e.slice(tab + 1);
    if (type !== "blob") continue;
    tree.push(path);
    if (paths.has(path)) blobs.push([path, oid]);
  }
  const sizes = new Map<string, number>();
  if (blobs.length > 0) {
    const buf = execFileSync("git", ["cat-file", "--batch"], { cwd: repo, input: blobs.map((b) => b[1]).join("\n") + "\n", maxBuffer: 1 << 30 });
    let off = 0;
    for (const [path] of blobs) {
      const nl = buf.indexOf(10, off);
      const header = buf.subarray(off, nl).toString("utf8").split(" ");
      const len = Number(header[2]);
      sizes.set(path, countLines(buf.subarray(nl + 1, nl + 1 + len).toString("latin1")));
      off = nl + 1 + len + 1;
    }
  }
  return { tree: tree.sort(), sizes };
}

const ROADMAP_FILE = /^(docs\/)?(roadmap|ROADMAP|Roadmap)(\.md|\.markdown|\.txt)?$/;

function readRoadmap(repo: string, rev: string, tree: string[]): RoadmapItem[] {
  const out: RoadmapItem[] = [];
  for (const path of tree.filter((p) => ROADMAP_FILE.test(p))) {
    const text = git(repo, ["show", `${rev}:${path}`]);
    for (const line of text.split("\n")) {
      const m = /^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(.+?)\s*$/.exec(line);
      if (m) out.push({ text: m[1]!, source: path });
    }
  }
  return out;
}

export function mineHistory(repo: string, opts: MineOptions = {}): History {
  const rev = opts.rev ?? "HEAD";
  const windowDays = opts.windowDays ?? 365;
  const halfLife = opts.halfLifeDays ?? 90;
  const minSupport = opts.minSupport ?? 3;
  const minConfidence = opts.minConfidence ?? 0.3;
  const maxFiles = opts.maxFilesPerCommit ?? 30;

  const head = git(repo, ["rev-parse", `${rev}^{commit}`]).trim();
  const asOf = new Date(git(repo, ["log", "-1", "--format=%cI", head]).trim()).toISOString();
  const asOfMs = Date.parse(asOf);

  const commits: CommitInfo[] = readLog(repo, head)
    .filter((c) => asOfMs - Date.parse(c.date) <= windowDays * DAY)
    .map((c) => ({
      ...c,
      tickets: ticketsIn(`${c.subject}\n${c.body}`),
      family: classifyFamily(c.subject, c.body),
      weight: Number.isFinite(halfLife) ? 2 ** (-Math.max(0, asOfMs - Date.parse(c.date)) / DAY / halfLife) : 1,
    }));

  const touched = new Set(commits.flatMap((c) => c.files.map((f) => f.path)));
  const { tree, sizes } = lineCounts(repo, head, touched);

  const files: Record<string, FileSignals> = {};
  const authors = new Map<string, Set<string>>();
  const tickets = new Map<string, Set<string>>();
  for (const c of commits) {
    for (const f of c.files) {
      const s = (files[f.path] ??= { path: f.path, commits: 0, churn: 0, size: sizes.get(f.path) ?? 0, hotspot: 0, authors: [], tickets: [], isTest: isTestPath(f.path), lastChanged: c.date });
      s.commits++;
      s.churn += f.added + f.deleted;
      if (c.date > s.lastChanged) s.lastChanged = c.date;
      (authors.get(f.path) ?? authors.set(f.path, new Set()).get(f.path)!).add(c.author);
      const t = tickets.get(f.path) ?? tickets.set(f.path, new Set()).get(f.path)!;
      for (const id of c.tickets) t.add(id);
    }
  }
  for (const s of Object.values(files)) {
    s.hotspot = s.commits * s.size;
    s.authors = [...authors.get(s.path)!].sort();
    s.tickets = [...tickets.get(s.path)!].sort(compareIds);
  }

  // Co-change: ordered pairs within a commit, weighted by recency.
  const wFile = new Map<string, number>();
  const pair = new Map<string, { n: number; w: number }>();
  for (const c of commits) {
    const paths = [...new Set(c.files.map((f) => f.path))];
    if (paths.length < 2 || paths.length > maxFiles) {
      for (const p of paths) if (paths.length <= maxFiles) wFile.set(p, (wFile.get(p) ?? 0) + c.weight);
      continue;
    }
    for (const a of paths) {
      wFile.set(a, (wFile.get(a) ?? 0) + c.weight);
      for (const b of paths) {
        if (a === b) continue;
        const k = `${a}\0${b}`;
        const e = pair.get(k) ?? { n: 0, w: 0 };
        e.n++;
        e.w += c.weight;
        pair.set(k, e);
      }
    }
  }
  const rules: CoChangeRule[] = [];
  for (const [k, e] of pair) {
    const [from, to] = k.split("\0") as [string, string];
    const confidence = Math.min(1, e.w / wFile.get(from)!);
    if (e.n >= minSupport && confidence >= minConfidence) rules.push({ from, to, support: e.n, confidence });
  }
  rules.sort((x, y) => (x.from < y.from ? -1 : x.from > y.from ? 1 : y.confidence - x.confidence || (x.to < y.to ? -1 : 1)));

  return {
    head,
    asOf,
    windowDays,
    halfLifeDays: Number.isFinite(halfLife) ? halfLife : null,
    minSupport,
    minConfidence,
    commits,
    files,
    rules,
    roadmap: readRoadmap(repo, head, tree),
    tree,
  };
}

/** Files a unified diff touches (both sides; /dev/null excluded), in order of appearance. */
export function changedFiles(patch: string): string[] {
  const out = new Set<string>();
  for (const line of patch.split("\n")) {
    const m = /^(?:\+\+\+ b\/|--- a\/)(.+?)\s*$/.exec(line);
    if (m) out.add(m[1]!);
  }
  return [...out];
}
