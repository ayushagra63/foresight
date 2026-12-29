#!/usr/bin/env -S node --disable-warning=ExperimentalWarning
// foresight CLI entry. Exit codes: 0 ok, 1 check failed, 2 usage error.
import { verifyLedger } from "@foresight/core";

const USAGE = "usage: foresight ledger verify <ledger.jsonl>";

export function main(argv: string[]): number {
  const [group, cmd, file] = argv;
  if (group === "ledger" && cmd === "verify" && file !== undefined) {
    const r = verifyLedger(file);
    if (r.ok) {
      process.stdout.write(`ledger ok: ${r.count} events\n`);
      return 0;
    }
    process.stderr.write(`LEDGER BROKEN at line ${r.line}: ${r.reason}\n`);
    return 1;
  }
  process.stderr.write(USAGE + "\n");
  return 2;
}

process.exitCode = main(process.argv.slice(2));
