#!/usr/bin/env -S node --disable-warning=ExperimentalWarning
// foresight CLI entry. Exit codes: 0 ok, 1 check failed, 2 usage error.
import { verifyLedger } from "@foresight/core";
import { BACKTEST_USAGE, tmBacktest } from "./tm-backtest.ts";

const USAGE = ["usage: foresight ledger verify <ledger.jsonl>", BACKTEST_USAGE].join("\n");

export async function main(argv: string[]): Promise<number> {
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
  if (group === "tm" && cmd === "backtest") return tmBacktest(argv.slice(2));
  process.stderr.write(USAGE + "\n");
  return 2;
}

process.exitCode = await main(process.argv.slice(2));
export {};
