import { makeRng, type Rng } from "./rng.ts";

/**
 * Normal cumulative distribution function (CDF).
 * Based on the error function and accurate rational approximations.
 * Satisfies: Phi(1.959963985) ≈ 0.975, Phi(-1.959963985) ≈ 0.025
 */
// Lead review fix: the previous normalCdf evaluated erfc(|z|) instead of
// Phi(z) = erfc(-z / sqrt 2) / 2, which inflated BCa intervals by ~30%.
// erfc via Numerical Recipes erfcc (fractional error < 1.2e-7).
function erfc(x: number): number {
  const z = Math.abs(x);
  const t = 1 / (1 + 0.5 * z);
  const r = t * Math.exp(-z * z - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418 + t * (-0.18628806 +
    t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))))));
  return x >= 0 ? r : 2 - r;
}

function normalCdf(z: number): number {
  return 0.5 * erfc(-z / Math.SQRT2);
}

/** Inverse normal: Abramowitz-Stegun 26.2.23 start, then two Newton steps on normalCdf. */
function normalQuantile(p: number): number {
  if (!(p > 0 && p < 1)) return p <= 0 ? -Infinity : Infinity;
  const q = p < 0.5 ? p : 1 - p;
  const t = Math.sqrt(-2 * Math.log(q));
  let x = t - (2.515517 + t * (0.802853 + t * 0.010328)) / (1 + t * (1.432788 + t * (0.189269 + t * 0.001308)));
  if (p < 0.5) x = -x;
  for (let i = 0; i < 2; i++) {
    const pdf = Math.exp(-0.5 * x * x) / Math.sqrt(2 * Math.PI);
    x -= (normalCdf(x) - p) / pdf;
  }
  return x;
}

export const _internal = { normalCdf, normalQuantile };

export interface ClusterBootstrapOptions<T> {
  /** Array of clusters (e.g., tickets). */
  clusters: T[];
  /** Function computing the statistic from a resampled cluster array. */
  statistic: (sample: T[]) => number;
  /** Number of bootstrap resamples (default 10000). */
  resamples?: number;
  /** Confidence level in (0, 1) (default 0.9). */
  conf?: number;
  /** Bootstrap method: "bca" or "percentile" (default "bca"). */
  method?: "bca" | "percentile";
  /** Random seed for reproducibility. */
  seed?: number;
}

export interface ClusterBootstrapResult {
  /** Statistic on the full data. */
  estimate: number;
  /** Lower confidence bound. */
  lo: number;
  /** Upper confidence bound. */
  hi: number;
  /** Method actually used ("bca" or "percentile"). */
  method: "bca" | "percentile";
  /** Number of resamples. */
  resamples: number;
  /** Standard error of the bootstrap distribution. */
  se: number;
}

/**
 * Clustered bootstrap with BCa (Bias-Corrected and Accelerated) or percentile CI.
 *
 * Resamples clusters with replacement, keeping each cluster's internal structure.
 * BCa computes bias correction z0 from the fraction of bootstrap stats below the
 * estimate, and acceleration from the jackknife. Falls back to percentile if
 * n_clusters < 10, jackknife is degenerate, or z0 is infinite.
 */
export function clusterBootstrap<T>(
  options: ClusterBootstrapOptions<T>
): ClusterBootstrapResult {
  const {
    clusters,
    statistic,
    resamples = 10000,
    conf = 0.9,
    method = "bca",
    seed = 0,
  } = options;

  const rng = seed !== undefined ? makeRng(seed) : makeRng(0);
  const n = clusters.length;

  // Compute estimate on full data
  const estimate = statistic(clusters);

  // Generate bootstrap resamples
  const bootStats: number[] = [];
  for (let i = 0; i < resamples; i++) {
    const sample: T[] = [];
    for (let j = 0; j < n; j++) {
      sample.push(clusters[rng.int(n)]!);
    }
    bootStats.push(statistic(sample));
  }

  // Compute standard error
  const bootMean = bootStats.reduce((a, b) => a + b, 0) / bootStats.length;
  const bootVar =
    bootStats.reduce((a, s) => a + (s - bootMean) ** 2, 0) / bootStats.length;
  const se = Math.sqrt(bootVar);

  // Compute quantiles
  const alpha = 1 - conf;
  const lowerAlpha = alpha / 2;
  const upperAlpha = 1 - alpha / 2;

  // Sort for percentile
  const sorted = [...bootStats].sort((a, b) => a - b);

  // Determine which method to use
  let useBca = method === "bca" && n >= 10;

  // Try BCa if requested and n >= 10
  let z0: number | null = null;
  let acc: number | null = null;

  if (useBca) {
    // Compute z0: bias correction from Efron 1987
    // z0 = Φ^(-1)((#{theta*_b < theta_hat} + 0.5 * #{theta*_b == theta_hat}) / B)
    const countLess = bootStats.filter((s) => s < estimate).length;
    const countEqual = bootStats.filter((s) => s === estimate).length;
    const frac = (countLess + 0.5 * countEqual) / bootStats.length;

    // Avoid edges (frac ~= 0 or 1) which give infinite z0
    if (frac < 0.0001 || frac > 0.9999) {
      useBca = false;
    } else {
      z0 = normalQuantile(frac);

      // Check for finite z0
      if (!isFinite(z0)) {
        useBca = false;
      }
    }
  }

  if (useBca) {
    // Compute acceleration from jackknife (leave-one-cluster-out)
    const jackStats: number[] = [];
    for (let i = 0; i < n; i++) {
      const looClusters = clusters.filter((_, idx) => idx !== i);
      jackStats.push(statistic(looClusters));
    }

    // Check if jackknife is degenerate (all equal)
    const minJack = Math.min(...jackStats);
    const maxJack = Math.max(...jackStats);
    if (Math.abs(maxJack - minJack) < 1e-10) {
      useBca = false;
    } else {
      const jackMean =
        jackStats.reduce((a, b) => a + b, 0) / jackStats.length;

      // Compute skewness of jackknife distribution (acceleration)
      // a = sum((theta_dot - theta_(i))^3) / (6 * (sum((theta_dot - theta_(i))^2))^(3/2))
      const diffs = jackStats.map((j) => jackMean - j);
      const sum3 = diffs.reduce((a, d) => a + d ** 3, 0);
      const sum2 = diffs.reduce((a, d) => a + d ** 2, 0);

      if (sum2 > 1e-10) {
        // Correct formula: sum3 / (6 * sum2^(3/2))
        acc = sum3 / (6 * Math.pow(sum2, 1.5));

        // Check if acceleration is reasonable
        if (!isFinite(acc)) {
          useBca = false;
        }
      } else {
        useBca = false;
      }
    }
  }

  // Percentile CI
  let lo: number, hi: number;

  if (!useBca) {
    // Percentile method: use linear interpolation between order statistics
    const nPlus1 = sorted.length;
    const loIdx = lowerAlpha * (nPlus1 - 1);
    const hiIdx = upperAlpha * (nPlus1 - 1);

    // Linear interpolation
    const lo_i = Math.floor(loIdx);
    const lo_frac = loIdx - lo_i;
    lo =
      sorted[lo_i]! * (1 - lo_frac) + (sorted[lo_i + 1] ?? sorted[lo_i]!) * lo_frac;

    const hi_i = Math.floor(hiIdx);
    const hi_frac = hiIdx - hi_i;
    hi =
      sorted[hi_i]! * (1 - hi_frac) + (sorted[hi_i + 1] ?? sorted[hi_i]!) * hi_frac;
  } else {
    // BCa method
    z0 = z0!;
    acc = acc!;
    const z_alpha_low = normalQuantile(lowerAlpha);
    const z_alpha_up = normalQuantile(upperAlpha);

    // Transform percentiles via acceleration and bias correction
    const z0PlusDenom_low = 1 - acc * (z0 + z_alpha_low);
    const z0PlusDenom_up = 1 - acc * (z0 + z_alpha_up);

    let p_low: number, p_up: number;

    if (Math.abs(z0PlusDenom_low) > 1e-10) {
      p_low = normalCdf(z0 + (z0 + z_alpha_low) / z0PlusDenom_low);
    } else {
      // Denominator too small, fall back to percentile
      p_low = lowerAlpha;
    }

    if (Math.abs(z0PlusDenom_up) > 1e-10) {
      p_up = normalCdf(z0 + (z0 + z_alpha_up) / z0PlusDenom_up);
    } else {
      p_up = upperAlpha;
    }

    // Clip to valid range
    p_low = Math.max(0, Math.min(1, p_low));
    p_up = Math.max(0, Math.min(1, p_up));

    // Convert quantiles to indices with linear interpolation
    const nPlus1 = sorted.length;
    const lo_idx = p_low * (nPlus1 - 1);
    const hi_idx = p_up * (nPlus1 - 1);

    const lo_i = Math.floor(lo_idx);
    const lo_frac = lo_idx - lo_i;
    lo =
      sorted[lo_i]! * (1 - lo_frac) +
      (sorted[lo_i + 1] ?? sorted[lo_i]!) * lo_frac;

    const hi_i = Math.floor(hi_idx);
    const hi_frac = hi_idx - hi_i;
    hi =
      sorted[hi_i]! * (1 - hi_frac) +
      (sorted[hi_i + 1] ?? sorted[hi_i]!) * hi_frac;
  }

  return {
    estimate,
    lo,
    hi,
    method: useBca ? "bca" : "percentile",
    resamples,
    se,
  };
}

/**
 * Expected value statistic: Σ p_t × mean(diffs_t)
 * where diffs_t are the paired differences for ticket t.
 */
export function expectedDelta(
  tickets: Array<{ p: number; diffs: number[] }>
): number {
  return tickets.reduce((sum, ticket) => {
    const meanDiff =
      ticket.diffs.reduce((a, b) => a + b, 0) / ticket.diffs.length;
    return sum + ticket.p * meanDiff;
  }, 0);
}

/**
 * Confidence interval for expectedDelta using clusterBootstrap.
 * Treats each ticket as a cluster; resampled clusters preserve their own probabilities.
 */
export function deltaCI(
  tickets: Array<{ p: number; diffs: number[] }>,
  options: Omit<ClusterBootstrapOptions<{ p: number; diffs: number[] }>, "clusters" | "statistic">
): ClusterBootstrapResult {
  const stat = (sample: Array<{ p: number; diffs: number[] }>) => {
    return expectedDelta(sample);
  };

  return clusterBootstrap({
    ...options,
    clusters: tickets,
    statistic: stat,
  });
}
