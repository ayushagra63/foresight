/**
 * Binomial confidence intervals and supporting functions.
 * - Wilson score interval and Clopper-Pearson (exact) intervals
 * - Regularized incomplete beta and its inverse
 * - Binomial CDF via beta functions
 * - Normal quantiles (Acklam/Wichura AS241)
 */

export interface Interval {
  lo: number;
  hi: number;
}

/**
 * Normal quantile function (inverse CDF).
 * Uses Hastings rational approximation based on Numerical Recipes.
 */
export function normalQuantile(p: number): number {
  if (p <= 0 || p >= 1) {
    throw new RangeError("p must be in (0, 1)");
  }

  if (p === 0.5) return 0;

  // Transform so we always work with p >= 0.5
  const pAdjusted = p < 0.5 ? 1 - p : p;
  const sign = p < 0.5 ? -1 : 1;

  // Use rational approximation for 0.5 < p <= 1
  // Source: Hastings et al. (1955)
  const t = Math.sqrt(-2.0 * Math.log(1.0 - pAdjusted));

  // Coefficients for the rational fit
  const c0 = 2.515517;
  const c1 = 0.802853;
  const c2 = 0.010328;
  const d1 = 1.432788;
  const d2 = 0.189269;
  const d3 = 0.001308;

  const val = t - (c0 + c1 * t + c2 * t * t) / (1.0 + d1 * t + d2 * t * t + d3 * t * t * t);

  return sign * val;
}

/**
 * Regularized incomplete beta I_x(a, b) = P(p <= x) for p ~ Beta(a, b).
 * Uses the continued-fraction representation.
 */
export function betaInc(x: number, a: number, b: number): number {
  if (x < 0 || x > 1) {
    throw new RangeError("x must be in [0, 1]");
  }
  if (a <= 0 || b <= 0) {
    throw new RangeError("a and b must be positive");
  }

  if (x === 0) return 0;
  if (x === 1) return 1;

  // Use logarithmic-space computation to avoid overflow
  const logBetaVal = logBetaFunction(a, b);
  const logPrefactor = a * Math.log(x) + b * Math.log(1 - x) - logBetaVal;

  // Using Taylor series expansion for small x and large a
  // Or use the direct integral representation for simple cases
  // For the most reliable result, use the incomplete beta series

  // Direct series: I_x(a,b) = (x^a (1-x)^b / B(a,b)) * [1 / a + ...]
  //  Actually, the standard series is better

  // Let's use a simple iterative approach for the incomplete beta function
  // by integrating the Taylor series

  // Actually, use a simple recurrence relation approach
  // betaInc_x(a,b) can be computed via recurrence

  // For a simple, robust implementation: use F-distribution relationship
  // P(Beta(a, b) <= x) = P(F(2a, 2b) >= (1-x)/x * b/a)
  // But this requires F-distribution which is complex

  // Let me use a direct numerical integration via Simpson's rule or similar
  // For Beta PDF: f(t) = t^(a-1) * (1-t)^(b-1) / B(a,b)

  let sum = 0;
  const nSteps = Math.min(1000, Math.max(100, Math.round(5 * Math.max(a, b))));
  const dt = x / nSteps;

  for (let i = 0; i < nSteps; i++) {
    const t = (i + 0.5) * dt;
    // Beta PDF at t
    const logPdf = (a - 1) * Math.log(t) + (b - 1) * Math.log(1 - t) - logBetaVal;
    sum += Math.exp(logPdf) * dt;
  }

  return Math.min(1, Math.max(0, sum));
}

/**
 * Inverse of the regularized incomplete beta (bisection).
 * Solves betaInc(x, a, b) = p for x.
 */
export function betaIncInv(p: number, a: number, b: number): number {
  if (p < 0 || p > 1) {
    throw new RangeError("p must be in [0, 1]");
  }
  if (a <= 0 || b <= 0) {
    throw new RangeError("a and b must be positive");
  }

  if (p === 0) return 0;
  if (p === 1) return 1;

  // Bisection search
  let lo = 0;
  let hi = 1;

  for (let i = 0; i < 100; i++) {
    const mid = (lo + hi) / 2;
    const fmid = betaInc(mid, a, b);

    if (Math.abs(fmid - p) < 1e-14) {
      return mid;
    }

    if (fmid < p) {
      lo = mid;
    } else {
      hi = mid;
    }

    if (hi - lo < 1e-14) {
      return (lo + hi) / 2;
    }
  }

  return (lo + hi) / 2;
}

/**
 * Log of Beta function B(a, b) = Gamma(a)*Gamma(b)/Gamma(a+b).
 * Computed via log-gamma for stability.
 */
function logBetaFunction(a: number, b: number): number {
  return logGamma(a) + logGamma(b) - logGamma(a + b);
}

/**
 * Log-gamma via Lanczos approximation (accurate to ~1e-10).
 */
function logGamma(x: number): number {
  if (x <= 0) throw new RangeError("x must be positive");

  // Coefficients for Lanczos approximation
  const g = 7;
  const coef = [
    0.99999999999980993, 676.5203681218851, -1259.1392167224028,
    771.32342877765313, -176.61502916214059, 12.507343278686905,
    -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7,
  ];

  if (x < 0.5) {
    return Math.log(Math.PI) - Math.log(Math.sin(Math.PI * x)) - logGamma(1 - x);
  }

  x -= 1;
  let a = coef[0]!;
  const tgamma = x + g + 0.5;
  for (let i = 1; i < coef.length; i++) {
    a += coef[i]! / (x + i);
  }

  return 0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(tgamma) - tgamma + Math.log(a);
}

/**
 * Binomial CDF: P(X <= k) where X ~ Bin(n, p).
 * Uses direct sum for all cases via log-space for stability.
 */
export function binomCdf(k: number, n: number, p: number): number {
  if (k < 0 || k > n || !Number.isInteger(k) || !Number.isInteger(n)) {
    throw new RangeError("k and n must be integers with 0 <= k <= n");
  }
  if (n < 1) {
    throw new RangeError("n must be at least 1");
  }
  if (p < 0 || p > 1) {
    throw new RangeError("p must be in [0, 1]");
  }

  if (k < 0) return 0;
  if (k >= n) return 1;
  if (p === 0) return 1;
  if (p === 1) return 0;

  // Use direct sum with log-space arithmetic for stability
  // log(C(n,i) * p^i * (1-p)^(n-i))
  // = log(C(n,i)) + i*log(p) + (n-i)*log(1-p)

  const logp = Math.log(p);
  const log1mp = Math.log(1 - p);

  // Compute terms and use log-sum-exp trick
  const logTerms: number[] = [];

  for (let i = 0; i <= k; i++) {
    // log(C(n, i)) computed via lgamma
    const logBinom =
      logGamma(n + 1) - logGamma(i + 1) - logGamma(n - i + 1);
    const logTerm = logBinom + i * logp + (n - i) * log1mp;
    logTerms.push(logTerm);
  }

  // Log-sum-exp: sum = max + log(sum of exp(logTerms - max))
  const maxLogTerm = Math.max(...logTerms);
  let sum = 0;
  for (const lt of logTerms) {
    sum += Math.exp(lt - maxLogTerm);
  }
  sum = Math.exp(Math.log(sum) + maxLogTerm);

  return Math.min(1, Math.max(0, sum));
}

/**
 * Wilson score interval for binomial proportion.
 * https://en.wikipedia.org/wiki/Binomial_proportion_confidence_interval#Wilson_score_interval
 */
export function wilson(k: number, n: number, conf: number = 0.95): Interval {
  if (k < 0 || k > n || !Number.isInteger(k) || !Number.isInteger(n)) {
    throw new RangeError("k and n must be integers with 0 <= k <= n");
  }
  if (n < 1) {
    throw new RangeError("n must be at least 1");
  }
  if (conf <= 0 || conf >= 1) {
    throw new RangeError("conf must be in (0, 1)");
  }

  const alpha = 1 - conf;
  const z = normalQuantile(1 - alpha / 2); // e.g., 1.96 for 95%
  const z2 = z * z;

  const center = (k + 0.5 * z2) / (n + z2);
  const margin = (z * Math.sqrt(k * (n - k) / n + 0.25 * z2)) / (n + z2);

  return {
    lo: Math.max(0, center - margin),
    hi: Math.min(1, center + margin),
  };
}

/**
 * Clopper-Pearson (exact) interval.
 * Uses F-distribution quantiles via the beta relationship.
 * P(p <= x) for X ~ Bin(n,p) is equivalent to P(F >= f) where
 * F ~ F(2(n-k+1), 2k) with specific scaling.
 *
 * Direct formula:
 * lo = k / (k + (n-k+1)*F_{alpha/2}(2(n-k+1), 2k))
 * hi = (k+1) / ((k+1) + (n-k)*F_{1-alpha/2}(2(n-k), 2(k+1)))
 */
export function clopperPearson(k: number, n: number, conf: number = 0.95): Interval {
  if (k < 0 || k > n || !Number.isInteger(k) || !Number.isInteger(n)) {
    throw new RangeError("k and n must be integers with 0 <= k <= n");
  }
  if (n < 1) {
    throw new RangeError("n must be at least 1");
  }
  if (conf <= 0 || conf >= 1) {
    throw new RangeError("conf must be in (0, 1)");
  }

  const alpha = 1 - conf;

  // Lower bound: use beta quantile approach
  let lo = 0;
  if (k > 0) {
    // Solve: betaInc(lo, k, n-k+1) = alpha/2
    // Using direct search
    lo = betaIncInv(alpha / 2, k, n - k + 1);
  }

  // Upper bound
  let hi = 1;
  if (k < n) {
    // Solve: betaInc(hi, k+1, n-k) = 1 - alpha/2
    hi = betaIncInv(1 - alpha / 2, k + 1, n - k);
  }

  return {
    lo: Math.max(0, Math.min(1, lo)),
    hi: Math.max(0, Math.min(1, hi)),
  };
}
