// Prices, cost estimates and the budget guard (brief 4.3, 5.13).
// First-party list prices per million tokens, confirmed in M0
// (research-notes.md, platform.claude.com pricing page, 2026-12-26). Cache
// writes are priced at the 1-hour rate (2x input), the conservative choice:
// query() in SDK 0.3.358 has no option to pick the TTL.

export interface Usage { input: number; output: number; cacheRead: number; cacheWrite: number }

interface Price { input: number; output: number; cacheRead: number; cacheWrite: number }

export const PRICES: Record<string, Price> = {
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.2 },
  "claude-sonnet-5-6": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 4 },
  "claude-opus-5-6": { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 8 },
};

function price(model: string): Price {
  const p = PRICES[model];
  if (!p) throw new Error(`no price for model ${model}; add it to PRICES with a source`);
  return p;
}

export function runCost(model: string, u: Usage): number {
  const p = price(model);
  return (u.input * p.input + u.output * p.output + u.cacheRead * p.cacheRead + u.cacheWrite * p.cacheWrite) / 1e6;
}

/** Meter "tokens" (brief 5.8): input-token equivalents, cached tokens at their real cost weight. */
export function weightedTokens(model: string, u: Usage): number {
  const p = price(model);
  return u.input + u.output + (u.cacheRead * p.cacheRead + u.cacheWrite * p.cacheWrite) / p.input;
}

export interface BatchLine extends Usage { model: string; runs: number }

/** Estimated USD for a batch: per-run expected usage times run count, summed. */
export function estimateBatch(lines: BatchLine[]): number {
  return lines.reduce((s, l) => s + l.runs * runCost(l.model, l), 0);
}

export class OverBudgetError extends Error {
  override name = "OverBudgetError";
}

export class BudgetGuard {
  readonly capUsd: number;
  spentUsd = 0;
  constructor(o: { capUsd: number; spentUsd?: number }) {
    if (!(o.capUsd >= 0)) throw new RangeError("capUsd must be >= 0");
    this.capUsd = o.capUsd;
    this.spentUsd = o.spentUsd ?? 0;
  }
  get remainingUsd(): number { return Math.max(0, this.capUsd - this.spentUsd); }
  get exhausted(): boolean { return this.spentUsd >= this.capUsd; }
  /** Throws unless the estimate fits the remaining budget or the user said yes (checkpoint C3). */
  approveBatch(estimateUsd: number, o: { humanApproved?: boolean } = {}): void {
    if (estimateUsd > this.remainingUsd && o.humanApproved !== true) {
      throw new OverBudgetError(`batch estimate $${estimateUsd.toFixed(2)} exceeds remaining budget $${this.remainingUsd.toFixed(2)} (cap $${this.capUsd.toFixed(2)}); needs the user's yes`);
    }
  }
  /** Throws if the cap is already reached; called before every run. */
  assertCanRun(): void {
    if (this.exhausted) throw new OverBudgetError(`budget exhausted: spent $${this.spentUsd.toFixed(2)} of $${this.capUsd.toFixed(2)}`);
  }
  record(costUsd: number): void { this.spentUsd += costUsd; }
}
