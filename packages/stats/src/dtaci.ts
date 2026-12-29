/**
 * DtACI: Dynamically-tuned Adaptive Conformal Inference
 *
 * Gibbs & Candès (arXiv 2208.08401, Algorithm 1): An ensemble of K experts,
 * each running ACI with a different step size gamma_k. The threshold alpha_t
 * is updated adaptively based on prediction errors, with exponential weights
 * on the pinball loss and exponential mixing over experts.
 *
 * Key features:
 * - Each expert k maintains alpha_t^k, initialized to alpha (the target coverage)
 * - Each expert maintains per-step error err_t^k = 1{beta_t < alpha_t^k}
 * - Weights updated via: w-bar^k = w^k exp(-eta * l^k), then w^k = (1-sigma)*w-bar^k + sigma/K*sum(w-bar)
 * - Alpha update: alpha^k_next = alpha^k + gamma_k * (alpha - err^k)
 * - Pinball loss: l^k = rho_alpha(beta - alpha^k) where rho_a(u) = a*u - min(0,u)
 * - Recommended parameters: sigma = 1/(2I), eta = sqrt(3/I) * sqrt((log(KI)+2)/((1-alpha)^2 alpha^3 + alpha^2(1-alpha)^3))
 *   with interval length I (default 100)
 *
 * Interface:
 * - next(): returns alpha_t (the current threshold to use)
 * - update(beta): where beta is the largest alpha that still covers this observation
 *                 under the original calibration (i.e., largest alpha at which
 *                 this beta would not trigger an error)
 */

export interface DtAciOptions {
  alpha?: number;
  gammas?: number[];
  intervalLength?: number;
}

export class DtACI {
  private alpha: number;
  private gammas: number[];
  private intervalLength: number;
  private eta: number;
  private sigma: number;

  private expertAlphas: number[]; // alpha_t^k for each expert
  private weights: number[]; // Exponential weights for each expert
  private K: number;

  constructor(options: DtAciOptions = {}) {
    this.alpha = options.alpha ?? 0.05;

    // Default gamma grid from the paper
    this.gammas = options.gammas ?? [0.001, 0.002, 0.004, 0.008, 0.016, 0.032, 0.064, 0.128];
    this.K = this.gammas.length;

    this.intervalLength = options.intervalLength ?? 100;

    // Compute recommended parameters from paper
    // sigma = 1 / (2 * I)
    this.sigma = 1 / (2 * this.intervalLength);

    // eta = sqrt(3/I) * sqrt((log(K*I) + 2) / ((1-alpha)^2 * alpha^3 + alpha^2 * (1-alpha)^3))
    const numerator = Math.log(this.K * this.intervalLength) + 2;
    const denom = Math.pow(1 - this.alpha, 2) * Math.pow(this.alpha, 3) +
                  Math.pow(this.alpha, 2) * Math.pow(1 - this.alpha, 3);
    this.eta = Math.sqrt(3 / this.intervalLength) * Math.sqrt(numerator / denom);

    // Initialize each expert with the target alpha
    this.expertAlphas = new Array(this.K).fill(this.alpha);
    this.weights = new Array(this.K).fill(1 / this.K);
  }

  /**
   * Get the current threshold alpha_t (weighted mixture of expert alphas).
   * Call this before observing the outcome and computing beta.
   * @returns alpha_t to use for this step (expected value form per paper)
   */
  next(): number {
    // Return weighted average of expert alphas
    let mixtureAlpha = 0;
    for (let k = 0; k < this.K; k++) {
      const alpha = this.expertAlphas[k];
      const weight = this.weights[k];
      if (alpha !== undefined && weight !== undefined) {
        mixtureAlpha += weight * alpha;
      }
    }
    return mixtureAlpha;
  }

  /**
   * Update the experts with the observation outcome.
   * @param beta The largest alpha at which this observation would still have been covered
   *             under the original calibration. A miss occurs when beta < alpha_t^k.
   *
   * Per Algorithm 1 (Gibbs & Candès 2022):
   * - For each expert k: err^k = 1{beta < alpha^k}
   * - Pinball loss: l^k = rho_alpha(beta - alpha^k) where rho_a(u) = a*u - min(0,u)
   * - Weight update (exponential weighting): w-bar^k = w^k * exp(-eta * l^k)
   * - Then mix: w^k_new = (1-sigma) * w-bar^k + sigma/K * sum(w-bar)
   * - Alpha update: alpha^k_new = alpha^k + gamma_k * (alpha - err^k)
   * - Normalize weights to avoid underflow
   */
  update(beta: number): void {
    // Compute weights before update: w-bar^k = w^k * exp(-eta * l^k)
    const wBar: number[] = new Array(this.K);
    let totalWBar = 0;

    for (let k = 0; k < this.K; k++) {
      const alphaK = this.expertAlphas[k]!;
      const wK = this.weights[k]!;

      // Error indicator: 1 if beta < alpha^k, 0 otherwise
      const errK = beta < alphaK ? 1 : 0;

      // Pinball loss: rho_alpha(u) = alpha * u - min(0, u)
      // With u = beta - alpha^k
      const u = beta - alphaK;
      const pinballLoss = this.alpha * u - Math.min(0, u);

      // Weight: w-bar^k = w^k * exp(-eta * l^k)
      const wBarK = wK * Math.exp(-this.eta * pinballLoss);
      wBar[k] = wBarK;
      totalWBar += wBarK;

      // Update alpha: alpha^k_new = alpha^k + gamma_k * (alpha - err^k)
      const gamma = this.gammas[k]!;
      const newAlpha = Math.max(0, Math.min(1, alphaK + gamma * (this.alpha - errK)));
      this.expertAlphas[k] = newAlpha;
    }

    // Avoid division by zero in degenerate cases
    if (totalWBar === 0) {
      totalWBar = 1e-10;
    }

    // Weight mixing: w^k_new = (1-sigma) * w-bar^k + sigma/K * sum(w-bar)
    for (let k = 0; k < this.K; k++) {
      const wBarK = wBar[k]!;
      this.weights[k] = (1 - this.sigma) * wBarK + (this.sigma / this.K) * totalWBar;
    }

    // Normalize weights to avoid underflow
    let totalWeight = 0;
    for (let k = 0; k < this.K; k++) {
      totalWeight += this.weights[k]!;
    }

    if (totalWeight > 0) {
      for (let k = 0; k < this.K; k++) {
        this.weights[k] = this.weights[k]! / totalWeight;
      }
    }
  }
}
