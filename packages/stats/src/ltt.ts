/**
 * Learn-Then-Test (LTT) for Twin certification via fixed-sequence testing.
 * Decision D8 in docs/decisions.md.
 */

import { binomCdf } from "./intervals.ts";

export interface LttStep {
  lambda: number;
  n: number; // number of labels with score >= lambda
  k: number; // number of disagreements among them
  p: number; // p-value: binomCdf(k, n, alpha)
  rejected: boolean; // whether we reject H0 (risk > alpha)
}

export interface LttResult {
  certified: boolean;
  lambda?: number; // chosen lambda if certified
  certifiedSet: number[]; // all lambdas in the certified set
  steps: LttStep[];
  action: "proceed-above-lambda" | "ask";
}

export interface LttParams {
  scores: number[]; // combined scores, one per label
  disagree: boolean[]; // true if Twin's proceed disagreed with human
  grid: number[]; // thresholds lambda_1 > lambda_2 > ... (strict to loose)
  alpha: number; // target risk (e.g., 0.05)
  delta: number; // significance level for fixed-sequence test (e.g., 0.05)
  cFp?: number; // cost of false proceed (default 10)
  cFn?: number; // cost of false negative/ask (default 1)
}

/**
 * Minimum number of clean labels (disagreements = 0) needed to reject H0: risk > alpha.
 * Returns the smallest n such that binomCdf(0, n, alpha) <= delta.
 */
export function minCleanLabels(alpha: number, delta: number): number {
  if (alpha <= 0 || alpha >= 1) {
    throw new RangeError("alpha must be in (0, 1)");
  }
  if (delta <= 0 || delta >= 1) {
    throw new RangeError("delta must be in (0, 1)");
  }

  // Binary search for smallest n
  let lo = 1;
  let hi = 10000;

  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    const pVal = binomCdf(0, mid, alpha);
    if (pVal <= delta) {
      hi = mid;
    } else {
      lo = mid + 1;
    }
  }

  return lo;
}

/**
 * Learn-Then-Test: fixed-sequence testing on the conditional risk.
 * Returns the certified set of lambdas and the chosen lambda (if any).
 */
export function learnThenTest(params: LttParams): LttResult {
  const {
    scores,
    disagree,
    grid,
    alpha,
    delta,
    cFp = 10,
    cFn = 1,
  } = params;

  // Validate inputs
  if (scores.length !== disagree.length) {
    throw new Error("scores and disagree must have the same length");
  }
  if (alpha <= 0 || alpha >= 1) {
    throw new RangeError("alpha must be in (0, 1)");
  }
  if (delta <= 0 || delta >= 1) {
    throw new RangeError("delta must be in (0, 1)");
  }
  if (grid.length === 0) {
    throw new Error("grid must be non-empty");
  }

  // Sort grid defensively: ensure strict descending
  const sortedGrid = [...grid].sort((a, b) => b - a);

  // Step 2-4: Fixed-sequence testing
  const steps: LttStep[] = [];
  const certifiedSet: number[] = [];

  for (const lambda of sortedGrid) {
    // Count labels with score >= lambda and disagreements among them
    let n = 0;
    let k = 0;
    for (let i = 0; i < scores.length; i++) {
      const score = scores[i];
      const disagrees = disagree[i];
      if (score !== undefined && score >= lambda) {
        n++;
        if (disagrees) k++;
      }
    }

    // Compute p-value: H0 is risk > alpha, so p = P(X <= k) where X ~ Bin(n, alpha)
    let p = 1.0;
    if (n > 0) {
      p = binomCdf(k, n, alpha);
    }

    // Test rejection: reject H0 if p <= delta
    const rejected = p <= delta;
    steps.push({ lambda, n, k, p, rejected });

    if (rejected) {
      certifiedSet.push(lambda);
    } else {
      // First failure: stop fixed-sequence testing
      break;
    }
  }

  // Step 6: Check if certified set is large enough
  const minN = minCleanLabels(alpha, delta);
  const isCertified = certifiedSet.length > 0;

  if (!isCertified) {
    return {
      certified: false,
      certifiedSet: [],
      steps,
      action: "ask",
    };
  }

  // Step 5: Within certified set, pick lambda minimizing cost function
  // cost(lambda) = cFp * (# disagree with score >= lambda) + cFn * (# agree with score < lambda)
  //              = cFp * k_lambda + cFn * (n_total - n_lambda)
  // where n_lambda = # labels with score >= lambda, k_lambda = disagreements among them

  let chosenLambda = certifiedSet[0]!; // default to strictest
  let minCost = Infinity;

  for (const lambda of certifiedSet) {
    let nLambda = 0;
    let kLambda = 0;
    for (let i = 0; i < scores.length; i++) {
      const score = scores[i];
      const disagrees = disagree[i];
      if (score !== undefined && score >= lambda) {
        nLambda++;
        if (disagrees) kLambda++;
      }
    }

    const nAgreeWithScoreLessThanLambda = scores.length - nLambda;
    const cost =
      cFp * kLambda + cFn * nAgreeWithScoreLessThanLambda;

    // Ties go to stricter (larger) lambda
    if (cost < minCost) {
      minCost = cost;
      chosenLambda = lambda;
    }
  }

  return {
    certified: true,
    lambda: chosenLambda,
    certifiedSet,
    steps,
    action: "proceed-above-lambda",
  };
}
