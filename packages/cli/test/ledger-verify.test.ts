import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appendEvent } from "@foresight/core";

const MAIN = fileURLToPath(new URL("../src/main.ts", import.meta.url));
let dir: string, file: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "foresight-cli-"));
  file = join(dir, "ledger.jsonl");
  for (const t of ["F1", "F2", "F3"]) appendEvent(file, { kind: "run", payload: { ticket: t } });
});
afterEach(() => rmSync(dir, { recursive: true, force: true })); // only this test's temp folder

function cli(...args: string[]) {
  return spawnSync(process.execPath, [MAIN, ...args], { encoding: "utf8" });
}

describe("foresight ledger verify", () => {
  it("exits 0 and reports the event count on a good ledger", () => {
    const r = cli("ledger", "verify", file);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("ledger ok: 3 events");
  });

  it("exits 1 and names the tampered line (M1 acceptance)", () => {
    const ls = readFileSync(file, "utf8").trimEnd().split("\n");
    const e = JSON.parse(ls[1]!);
    e.payload.ticket = "F9";
    ls[1] = JSON.stringify(e);
    writeFileSync(file, ls.join("\n") + "\n");
    const r = cli("ledger", "verify", file);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/LEDGER BROKEN at line 2/);
  });

  it("exits 2 with usage on bad arguments", () => {
    const r = cli("ledger");
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/usage/i);
  });
});
