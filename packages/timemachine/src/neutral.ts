// World-neutral tickets (brief 5.4): a future ticket may not name an identifier or file that exists in only
// one design. Deterministic (the brief's "checker agent" is this check; an LLM pass can be added on top).
// The identifier rule is the one the M2 fixture acceptance test uses, plus UPPER_SNAKE constants.

import { git } from "@foresight/history";

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const word = (x: string) => new RegExp(`(?<![A-Za-z0-9_])${esc(x)}(?![A-Za-z0-9_])`);

function addedIdentifiers(patch: string): Set<string> {
  const lines = patch.split("\n");
  const files = lines.filter((l) => l.startsWith("+++ b/")).map((l) => l.slice(6).trim());
  const body = lines.filter((l) => l.startsWith("+") && !l.startsWith("+++")).join("\n");
  return new Set([
    ...(body.match(/\b[a-z][a-z0-9]*[A-Z][A-Za-z0-9]*\b/g) ?? []),
    ...(body.match(/\b[a-z]+_[a-z_]+\b/g) ?? []),
    ...(body.match(/\b[A-Z][A-Z0-9]*_[A-Z0-9_]+\b/g) ?? []),
    ...files,
    ...files.map((f) => f.split("/").pop()!),
  ]);
}

/**
 * Identifiers and files added by some designs but not all, that the base tree and the neutral text
 * (today's ticket) do not already use.
 */
export function designSpecificIdentifiers(repo: string, patches: Record<string, string>, neutralText = "", rev = "HEAD"): string[] {
  const sets = Object.values(patches).map(addedIdentifiers);
  const all = new Set(sets.flatMap((s) => [...s]));
  const files = git(repo, ["ls-tree", "-r", "--name-only", rev]).split("\n").filter(Boolean);
  const blobs = git(repo, ["grep", "-I", "-h", "--no-color", "-e", "", rev, "--"], undefined).toString();
  const baseText = `${blobs}\n${files.join("\n")}\n${neutralText}`;
  const out: string[] = [];
  for (const x of all) {
    if (sets.length > 1 && sets.every((s) => s.has(x))) continue;
    if (word(x).test(baseText)) continue;
    out.push(x);
  }
  return out.sort();
}

function strings(v: unknown, out: string[] = []): string[] {
  if (typeof v === "string") out.push(v);
  else if (Array.isArray(v)) for (const x of v) strings(x, out);
  else if (v && typeof v === "object") for (const x of Object.values(v)) strings(x, out);
  return out;
}

export type NeutralResult = { ok: true } | { ok: false; identifiers: string[] };

export function checkNeutral(ticket: unknown, ids: string[]): NeutralResult {
  const text = strings(ticket).join("\n");
  const hits = ids.filter((x) => word(x).test(text));
  return hits.length === 0 ? { ok: true } : { ok: false, identifiers: hits };
}
