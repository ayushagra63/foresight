import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import * as fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  GENESIS_HASH,
  appendEvent,
  canonicalJSON,
  verifyLedger,
} from "../src/ledger.ts";

let dir: string;
let file: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "foresight-ledger-"));
  file = join(dir, "ledger.jsonl");
});

afterEach(() => {
  // Only removes the temp folder this test created in beforeEach.
  rmSync(dir, { recursive: true, force: true });
});

const fixedClock = () => new Date("2026-12-26T12:00:00.000Z");

function writeThree(): void {
  appendEvent(file, { kind: "run", payload: { ticket: "F1", tokens: 1200 } }, { now: fixedClock });
  appendEvent(file, { kind: "run", payload: { ticket: "F2", tokens: 900 } }, { now: fixedClock });
  appendEvent(file, { kind: "forecast", payload: { family: "query-variant", p: 0.7 } }, { now: fixedClock });
}

function lines(): string[] {
  return readFileSync(file, "utf8").split("\n").filter((l) => l !== "");
}

function rewrite(ls: string[]): void {
  writeFileSync(file, ls.join("\n") + "\n");
}

function sha256(s: string): string {
  return createHash("sha256").update(s).digest("hex");
}

describe("ledger append", () => {
  it("builds a hash chain from the genesis hash", () => {
    writeThree();
    const events = lines().map((l) => JSON.parse(l));
    expect(events.map((e) => e.id)).toEqual(["E-0001", "E-0002", "E-0003"]);
    expect(events[0].prevHash).toBe(GENESIS_HASH);
    expect(events[1].prevHash).toBe(events[0].hash);
    expect(events[2].prevHash).toBe(events[1].hash);
    // D11: hash = sha256(prevHash + canonicalJSON({ id, ts, kind, payload })).
    const { id, ts, kind, payload } = events[1];
    expect(events[1].hash).toBe(sha256(events[1].prevHash + canonicalJSON({ id, ts, kind, payload })));
    expect(events[0].ts).toBe("2026-12-26T12:00:00.000Z");
  });

  it("returns the event it wrote", () => {
    const e = appendEvent(file, { kind: "gate", payload: { id: "G-1" } });
    expect(e.id).toBe("E-0001");
    expect(JSON.parse(lines()[0]!)).toEqual(e);
  });

  it("refuses to chain onto a corrupt last line", () => {
    writeThree();
    writeFileSync(file, readFileSync(file, "utf8") + "{not json\n");
    expect(() => appendEvent(file, { kind: "run", payload: {} })).toThrow(/line 4/);
  });
});

describe("ledger verify", () => {
  it("passes an untouched ledger", () => {
    writeThree();
    expect(verifyLedger(file)).toEqual({ ok: true, count: 3 });
  });

  it("passes an empty ledger", () => {
    writeFileSync(file, "");
    expect(verifyLedger(file)).toEqual({ ok: true, count: 0 });
  });

  it("fails loudly on a missing file", () => {
    const r = verifyLedger(join(dir, "nope.jsonl"));
    expect(r.ok).toBe(false);
  });

  it("detects a tampered payload and names the line (M1 acceptance)", () => {
    writeThree();
    const ls = lines();
    const e = JSON.parse(ls[1]!);
    e.payload.tokens = 1; // someone makes run F2 look cheaper
    ls[1] = JSON.stringify(e);
    rewrite(ls);
    const r = verifyLedger(file);
    expect(r).toMatchObject({ ok: false, line: 2 });
    if (!r.ok) expect(r.reason).toMatch(/hash/);
  });

  it("detects a tampered line even when its own hash is re-forged", () => {
    writeThree();
    const ls = lines();
    const e = JSON.parse(ls[1]!);
    e.payload.tokens = 1;
    e.hash = sha256(e.prevHash + canonicalJSON({ id: e.id, ts: e.ts, kind: e.kind, payload: e.payload }));
    ls[1] = JSON.stringify(e);
    rewrite(ls);
    expect(verifyLedger(file)).toMatchObject({ ok: false, line: 3 });
  });

  it.each([
    ["kind", (e: Record<string, unknown>) => { e.kind = "human.decision"; }],
    ["ts", (e: Record<string, unknown>) => { e.ts = "2020-01-01T00:00:00.000Z"; }],
  ])("D11: detects an edited %s field", (_field, edit) => {
    writeThree();
    const ls = lines();
    const e = JSON.parse(ls[1]!);
    edit(e);
    ls[1] = JSON.stringify(e);
    rewrite(ls);
    expect(verifyLedger(file)).toMatchObject({ ok: false, line: 2 });
  });

  it("detects a deleted middle line", () => {
    writeThree();
    const ls = lines();
    rewrite([ls[0]!, ls[2]!]);
    expect(verifyLedger(file)).toMatchObject({ ok: false, line: 2 });
  });

  it("detects reordered lines", () => {
    writeThree();
    const ls = lines();
    rewrite([ls[0]!, ls[2]!, ls[1]!]);
    expect(verifyLedger(file)).toMatchObject({ ok: false, line: 2 });
  });

  it("detects a malformed line", () => {
    writeThree();
    const ls = lines();
    ls[2] = ls[2]!.slice(0, 20);
    rewrite(ls);
    expect(verifyLedger(file)).toMatchObject({ ok: false, line: 3 });
  });

  it("detects a line with a missing field", () => {
    writeThree();
    const ls = lines();
    const e = JSON.parse(ls[0]!);
    delete e.prevHash;
    ls[0] = JSON.stringify(e);
    rewrite(ls);
    expect(verifyLedger(file)).toMatchObject({ ok: false, line: 1 });
  });
});

describe("canonicalJSON", () => {
  it("sorts keys at every depth and drops whitespace", () => {
    expect(canonicalJSON({ b: 1, a: { d: [3, { z: 0, y: 1 }], c: null } })).toBe(
      '{"a":{"c":null,"d":[3,{"y":1,"z":0}]},"b":1}',
    );
  });

  it("rejects values JSON cannot round-trip", () => {
    expect(() => canonicalJSON({ a: undefined })).toThrow();
    expect(() => canonicalJSON(Number.NaN)).toThrow();
    expect(() => canonicalJSON(new Date(0))).toThrow();
  });

  it("property: survives a JSON round trip unchanged", () => {
    fc.assert(
      fc.property(fc.jsonValue(), (v) => {
        expect(canonicalJSON(JSON.parse(JSON.stringify(v)))).toBe(canonicalJSON(v));
      }),
      { numRuns: 500 },
    );
  });

  it("property: ignores key insertion order", () => {
    fc.assert(
      fc.property(fc.dictionary(fc.string(), fc.jsonValue()), (o) => {
        const reversed = Object.fromEntries(Object.entries(o).reverse());
        expect(canonicalJSON(reversed)).toBe(canonicalJSON(o));
      }),
      { numRuns: 500 },
    );
  });
});
