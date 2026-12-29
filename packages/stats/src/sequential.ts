/**
 * Sequential tools for drift and anytime-valid stopping.
 *
 * References:
 * - Waudby-Smith & Ramdas (arXiv 2010.09686): Hedged capital via predictable plug-in betting
 *   for two-sided confidence sequences that remain valid however often they are checked.
 * - Page (1954): Cumulative sum control chart; log-likelihood-ratio CUSUM.
 */

/**
 * BettingCS: Betting confidence sequence for the mean of observations in [0, 1].
 *
 * Implements Waudby-Smith & Ramdas (arXiv 2010.09686), Theorem 3 / equations (27)-(28).
 * Maintains a time-uniform two-sided confidence interval using a grid-based approach
 * with hedged betting capital.
 *
 * Key properties:
 * - Anytime valid: the interval is always valid, no matter how often you check.
 * - Nested: intervals monotonically shrink (in set containment).
 * - Conservative: running intersection of grid cells ensures we never cut a grid cell
 *   that wasn't actually rejected.
 */
export interface BettingCSOptions {
  alpha?: number;
  gridSize?: number;
}

export class BettingCS {
  private alpha: number;
  private gridSize: number;
  private grid: number[]; // Grid points m in [0, 1]
  private logCapitalPlus: Float64Array; // Log K+ for upper bets
  private logCapitalMinus: Float64Array; // Log K- for lower bets
  private t: number = 0;
  private sumX: number = 0;
  private sumX2: number = 0;
  private prevLo: number = 0;
  private prevHi: number = 1;

  constructor(options: BettingCSOptions = {}) {
    this.alpha = options.alpha ?? 0.05;
    this.gridSize = options.gridSize ?? 100;

    // Initialize grid uniformly in [0, 1]
    this.grid = [];
    for (let i = 0; i < this.gridSize; i++) {
      this.grid.push(i / Math.max(1, this.gridSize - 1));
    }

    // Initialize log-capitals at 0 for all grid points
    this.logCapitalPlus = new Float64Array(this.grid.length);
    this.logCapitalMinus = new Float64Array(this.grid.length);
  }

  /**
   * Update the confidence sequence with a new observation.
   * @param x Observation in [0, 1] (typically 0 or 1 for Bernoulli).
   */
  update(x: number): void {
    this.t++;
    this.sumX += x;
    this.sumX2 += x * x;

    // Estimate mean and variance using plug-in
    // mu_hat_t = (1/2 + sum x_i) / (t + 1)
    // sigma2_hat_t = (1/4 + sum (x_i - mu_hat_i)^2) / (t + 1)
    const muHat = (0.5 + this.sumX) / (this.t + 1);
    const numeratorVar = 0.25 + this.sumX2 - this.t * muHat * muHat;
    const sigma2Hat = Math.max(0.0001, numeratorVar / (this.t + 1));

    // Compute lambda_t using the paper's exact formula
    const logTerm = Math.log(2 / this.alpha);
    let lambda = 0;

    if (this.t === 1) {
      lambda = Math.sqrt(2 * logTerm / (0.25 * Math.log(2)));
    } else {
      // Paper's formula: sqrt(2*log(2/alpha) / (sigma2_hat * t * log(1+t)))
      const denom = Math.max(0.0001, sigma2Hat) * this.t * Math.log(1 + this.t);
      lambda = Math.sqrt(2 * logTerm / denom);
    }

    const c = 0.5;

    // For each grid point, update hedged capital
    for (let i = 0; i < this.grid.length; i++) {
      const m = this.grid[i]!;

      // Truncated lambdas
      const lambdaPlus = m > 1e-9 ? Math.min(lambda, c / m) : lambda;
      const lambdaMinus = m < 1 - 1e-9 ? Math.min(lambda, c / (1 - m)) : lambda;

      // Update log K+ and log K-
      const kPlusMultiplier = 1 + lambdaPlus * (x - m);
      this.logCapitalPlus[i]! += Math.log(Math.max(0.00001, kPlusMultiplier));

      const kMinusMultiplier = 1 - lambdaMinus * (x - m);
      this.logCapitalMinus[i]! += Math.log(Math.max(0.00001, kMinusMultiplier));
    }
  }

  /**
   * Get the anytime-valid two-sided confidence interval.
   * @returns {lo, hi} where {m : K_t(m) < 1/alpha} ⊆ [lo, hi]
   */
  interval(): { lo: number; hi: number } {
    const threshold = Math.log(1 / this.alpha);
    const theta = 0.5;

    let loIdx = -1;
    let hiIdx = -1;

    // Find indices of grid points in the confidence set
    for (let i = 0; i < this.grid.length; i++) {
      const logKPlus = this.logCapitalPlus[i]!;
      const logKMinus = this.logCapitalMinus[i]!;

      // Hedged capital: K_t(m) = theta * K+_t(m) + (1-theta) * K-_t(m)
      const logKTheta = this._logSumExp(
        Math.log(theta) + logKPlus,
        Math.log(1 - theta) + logKMinus
      );

      if (logKTheta < threshold) {
        if (loIdx === -1) loIdx = i;
        hiIdx = i;
      }
    }

    // If no points in confidence set, return previous interval
    if (loIdx === -1) {
      return { lo: this.prevLo, hi: this.prevHi };
    }

    // Expand conservatively to cell boundaries
    let lo = loIdx > 0 ? (this.grid[loIdx - 1]! + this.grid[loIdx]!) / 2 : 0;
    let hi = hiIdx < this.grid.length - 1 ? (this.grid[hiIdx]! + this.grid[hiIdx + 1]!) / 2 : 1;

    // Ensure running intersection (nested)
    lo = Math.max(lo, this.prevLo);
    hi = Math.min(hi, this.prevHi);

    this.prevLo = lo;
    this.prevHi = hi;

    return {
      lo: Math.max(0, Math.min(1, lo)),
      hi: Math.max(0, Math.min(1, hi))
    };
  }

  /**
   * Compute log(exp(a) + exp(b)) stably using log-sum-exp trick.
   */
  private _logSumExp(a: number, b: number): number {
    if (!isFinite(a) || !isFinite(b)) {
      return Math.max(a, b);
    }
    const maxVal = Math.max(a, b);
    const diff = a - b;
    if (Math.abs(diff) > 50) {
      return maxVal;
    }
    return maxVal + Math.log(1 + Math.exp(-Math.abs(diff)));
  }

  /**
   * Check if lower bound exceeds a threshold (for drift alarm).
   * @param threshold Alarm threshold
   * @returns true if lo > threshold
   */
  exceeds(threshold: number): boolean {
    const { lo } = this.interval();
    return lo > threshold;
  }
}

/**
 * BernoulliCusum: Cumulative sum control chart for Bernoulli rate shifts.
 *
 * Uses log-likelihood-ratio CUSUM (Page 1954):
 * S_t = max(0, S_{t-1} + LLR(x_t))
 *
 * where LLR(x) = x * log(p1/p0) + (1-x) * log((1-p1)/(1-p0))
 *
 * Alarm fires when S_t >= h.
 */
export interface BernoulliCusumOptions {
  p0: number; // In-control error rate
  p1: number; // Out-of-control error rate
  h: number; // Decision threshold
}

export interface CusumUpdateResult {
  s: number;
  alarm: boolean;
}

export class BernoulliCusum {
  private p0: number;
  private p1: number;
  private h: number;
  public s: number = 0;

  constructor(options: BernoulliCusumOptions) {
    this.p0 = options.p0;
    this.p1 = options.p1;
    this.h = options.h;
  }

  /**
   * Update CUSUM with a new observation.
   * @param x Binary observation (0 or 1)
   * @returns {s, alarm} current sum and whether alarm fired
   */
  update(x: number): CusumUpdateResult {
    // Compute log-likelihood ratio
    const llr =
      x * Math.log(this.p1 / this.p0) + (1 - x) * Math.log((1 - this.p1) / (1 - this.p0));

    // Update CUSUM: take max with 0 to reset on downturns
    this.s = Math.max(0, this.s + llr);

    return {
      s: this.s,
      alarm: this.s >= this.h,
    };
  }

  /**
   * Reset the CUSUM statistic.
   */
  reset(): void {
    this.s = 0;
  }
}

/**
 * Compute CUSUM threshold for a given Average Run Length (ARL).
 * Optional: implemented using simulation or approximation.
 *
 * @param p0 In-control error rate
 * @param p1 Out-of-control error rate
 * @param targetArl Target Average Run Length under H0
 * @param seed Random seed for simulation
 * @returns Threshold h such that ARL(h, p0) ≈ targetArl
 */
export function cusumThresholdForArl(
  p0: number,
  p1: number,
  targetArl: number,
  seed: number
): number {
  // Wald's approximation: h ≈ log(targetArl) / KL-divergence
  // For Bernoulli: KL = p1*log(p1/p0) + (1-p1)*log((1-p1)/(1-p0))

  const kl = p1 * Math.log(p1 / p0) + (1 - p1) * Math.log((1 - p1) / (1 - p0));

  if (kl <= 0) {
    return 10; // Default if KL is degenerate
  }

  return Math.log(targetArl) / kl;
}
