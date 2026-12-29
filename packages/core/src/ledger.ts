// Append-only, hash-chained JSONL event ledger (brief section 4.1).
//
// Each line is one event: { id, ts, kind, payload, prevHash, hash }, where
//   hash = sha256(prevHash + canonicalJSON({ id, ts, kind, payload }))
// and the first event chains from GENESIS_HASH. Editing, deleting, reordering
// or corrupting any line breaks the chain at or after that line.
//
// D11: the brief's formula hashed only the payload, so relabelling an event's
// kind (for example twin.decision as human.decision) or backdating its ts went
// undetected. The hash now covers every field except itself.
//
// Known limits: a hash chain alone cannot detect truncation of the LAST lines
// (needs an externally stored head hash, planned with signed Twin events in
// M7). Single writer assumed: appendEvent reads the last line, then appends.

import { createHash } from "node:crypto";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { z } from "zod";

export const GENESIS_HASH = "0".repeat(64);

const hex64 = z.string().regex(/^[0-9a-f]{64}$/);

export const LedgerEventSchema = z.object({
  id: z.string().regex(/^E-\d{4,}$/),
  ts: z.iso.datetime(),
  kind: z.string().min(1),
  payload: z.unknown(),
  prevHash: hex64,
  hash: hex64,
});

export type LedgerEvent = z.infer<typeof LedgerEventSchema>;

export type VerifyResult =
  | { ok: true; count: number }
  | { ok: false; line: number; reason: string };

/**
 * Deterministic JSON: object keys sorted at every depth, no whitespace.
 * Throws on anything JSON cannot round-trip exactly (undefined, NaN,
 * Infinity, bigint, functions, class instances such as Date), so the hash
 * computed at append time always equals the one recomputed from the file.
 */
export function canonicalJSON(value: unknown): string {
  if (value === null) return "null";
  switch (typeof value) {
    case "string":
    case "boolean":
      return JSON.stringify(value);
    case "number":
      if (!Number.isFinite(value)) throw new TypeError(`canonicalJSON: non-finite number ${value}`);
      return JSON.stringify(value);
    case "object": {
      if (Array.isArray(value)) return `[${value.map(canonicalJSON).join(",")}]`;
      const proto = Object.getPrototypeOf(value);
      if (proto !== Object.prototype && proto !== null) {
        throw new TypeError("canonicalJSON: only plain objects are allowed");
      }
      const obj = value as Record<string, unknown>;
      const keys = Object.keys(obj).sort();
      return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJSON(obj[k])}`).join(",")}}`;
    }
    default:
      throw new TypeError(`canonicalJSON: unsupported type ${typeof value}`);
  }
}

function sha256Hex(s: string): string {
  return createHash("sha256").update(s, "utf8").digest("hex");
}

export function eventHash(
  prevHash: string,
  e: { id: string; ts: string; kind: string; payload: unknown },
): string {
  return sha256Hex(prevHash + canonicalJSON({ id: e.id, ts: e.ts, kind: e.kind, payload: e.payload }));
}

function formatId(n: number): string {
  return `E-${String(n).padStart(4, "0")}`;
}

function readLines(path: string): string[] {
  const text = readFileSync(path, "utf8");
  if (text === "") return [];
  const parts = text.split("\n");
  if (parts[parts.length - 1] === "") parts.pop(); // trailing newline
  return parts;
}

export interface AppendOptions {
  now?: () => Date;
}

export function appendEvent(
  path: string,
  input: { kind: string; payload: unknown },
  opts: AppendOptions = {},
): LedgerEvent {
  const existing = existsSync(path) ? readLines(path) : [];
  let prevHash = GENESIS_HASH;
  const last = existing[existing.length - 1];
  if (last !== undefined) {
    const parsed = LedgerEventSchema.safeParse(safeJSON(last));
    if (!parsed.success) {
      throw new Error(`ledger: refusing to append, line ${existing.length} is not a valid event`);
    }
    prevHash = parsed.data.hash;
  }
  const body = {
    id: formatId(existing.length + 1),
    ts: (opts.now ?? (() => new Date()))().toISOString(),
    kind: input.kind,
    payload: input.payload,
  };
  const event: LedgerEvent = { ...body, prevHash, hash: eventHash(prevHash, body) };
  appendFileSync(path, JSON.stringify(event) + "\n", { flag: "a" });
  return event;
}

function safeJSON(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}

export function verifyLedger(path: string): VerifyResult {
  if (!existsSync(path)) return { ok: false, line: 0, reason: `ledger file not found: ${path}` };
  const ls = readLines(path);
  let prevHash = GENESIS_HASH;
  for (let i = 0; i < ls.length; i++) {
    const line = i + 1;
    const raw = safeJSON(ls[i]!);
    if (raw === undefined) return { ok: false, line, reason: "line is not valid JSON" };
    const parsed = LedgerEventSchema.safeParse(raw);
    if (!parsed.success) {
      return { ok: false, line, reason: `bad event shape: ${parsed.error.issues[0]?.message ?? "invalid"}` };
    }
    const e = parsed.data;
    if (e.id !== formatId(line)) return { ok: false, line, reason: `id ${e.id} out of sequence, expected ${formatId(line)}` };
    if (e.prevHash !== prevHash) return { ok: false, line, reason: "prevHash does not match the previous line's hash" };
    let expected: string;
    try {
      expected = eventHash(e.prevHash, e);
    } catch (err) {
      return { ok: false, line, reason: `payload not canonicalizable: ${(err as Error).message}` };
    }
    if (e.hash !== expected) return { ok: false, line, reason: "hash does not match prevHash + event fields" };
    prevHash = e.hash;
  }
  return { ok: true, count: ls.length };
}
