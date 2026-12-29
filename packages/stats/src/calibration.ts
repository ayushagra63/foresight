/**
 * Isotonic regression using Pool Adjacent Violators Algorithm (PAVA).
 * Calibration and skill metrics for probabilistic forecasts.
 */

export interface Block {
  xMin: number;
  xMax: number;
  value: number;
  weight: number;
}

export interface IsotonicModel {
  predict(x: number): number;
  blocks: Block[];
}

/**
 * Fit isotonic regression to (x, y) data with optional weights.
 * Uses PAVA for non-decreasing monotone fit.
 * Handles ties in x by pooling them first.
 *
 * @param x x-coordinates (should be sorted for best numerical behavior)
 * @param y y-values
 * @param weights optional sample weights (default: uniform)
 * @returns IsotonicModel with predict() and blocks
 * @throws RangeError if inputs are invalid
 */
export function fitIsotonic(
  x: number[],
  y: number[],
  weights?: number[]
): IsotonicModel {
  if (x.length === 0 || y.length === 0) {
    throw new RangeError("x and y must not be empty");
  }
  if (x.length !== y.length) {
    throw new RangeError("x and y must have the same length");
  }
  if (weights !== undefined && weights.length !== x.length) {
    throw new RangeError("weights must have the same length as x and y");
  }

  // Pool tied x values by averaging y within each tie group
  const sortedIndices = Array.from({ length: x.length }, (_, i) => i).sort(
    (i, j) => {
      const xi = x[i];
      const xj = x[j];
      if (xi === undefined || xj === undefined) return 0;
      return xi - xj;
    }
  );

  interface TieGroup {
    x: number;
    y: number;
    w: number;
  }

  const groups: TieGroup[] = [];
  let i = 0;
  while (i < sortedIndices.length) {
    const idx_i = sortedIndices[i];
    if (idx_i === undefined) break;
    const xi = x[idx_i];
    if (xi === undefined) break;
    let sumY = 0;
    let sumW = 0;
    let j = i;
    while (j < sortedIndices.length) {
      const idx_j = sortedIndices[j];
      if (idx_j === undefined) break;
      const xj = x[idx_j];
      if (xj === undefined || xj !== xi) break;
      const wy = y[idx_j];
      if (wy === undefined) break;
      const w = weights && weights[idx_j] ? weights[idx_j] : 1;
      sumY += wy * (w ?? 1);
      sumW += w ?? 1;
      j++;
    }
    groups.push({ x: xi, y: sumY / sumW, w: sumW });
    i = j;
  }

  // Apply PAVA: start with isotonic blocks, merge violators
  interface PAVABlock {
    xMin: number;
    xMax: number;
    y: number;
    w: number;
  }

  let blocks: PAVABlock[] = groups.map((g) => ({
    xMin: g.x,
    xMax: g.x,
    y: g.y,
    w: g.w,
  }));

  let changed = true;
  while (changed) {
    changed = false;
    for (let j = 0; j < blocks.length - 1; j++) {
      const bj = blocks[j];
      const bj1 = blocks[j + 1];
      if (!bj || !bj1) break;
      if (bj.y > bj1.y) {
        // Merge blocks j and j+1
        const merged: PAVABlock = {
          xMin: bj.xMin,
          xMax: bj1.xMax,
          y: (bj.y * bj.w + bj1.y * bj1.w) / (bj.w + bj1.w),
          w: bj.w + bj1.w,
        };
        blocks.splice(j, 2, merged);
        changed = true;
        // Don't increment j; check the new merged block against j+1
        j--;
      }
    }
  }

  // Convert to Block format
  const finalBlocks: Block[] = blocks.map((b) => ({
    xMin: b.xMin,
    xMax: b.xMax,
    value: b.y,
    weight: b.w,
  }));

  // Find the global range for clamping
  const firstBlock = finalBlocks[0];
  const lastBlock = finalBlocks[finalBlocks.length - 1];
  if (!firstBlock || !lastBlock) {
    throw new RangeError("No blocks created");
  }
  const globalXMin = firstBlock.xMin;
  const globalXMax = lastBlock.xMax;

  /**
   * Predict using step interpolation (piecewise constant at block value).
   * Maps x to the block it falls in, clamped to [globalXMin, globalXMax].
   */
  const predict = (xi: number): number => {
    let xClamped = xi;
    if (xClamped < globalXMin) xClamped = globalXMin;
    if (xClamped > globalXMax) xClamped = globalXMax;

    // Find the block containing xClamped
    for (const block of finalBlocks) {
      if (xClamped >= block.xMin && xClamped <= block.xMax) {
        return block.value;
      }
    }

    // Should not reach here, but return the last block's value as fallback
    const lastBlock = finalBlocks[finalBlocks.length - 1];
    return lastBlock ? lastBlock.value : 0;
  };

  return { predict, blocks: finalBlocks };
}

/**
 * Brier score: mean squared error of probability predictions.
 * Brier(p, y) = mean((p - y)^2)
 *
 * @param p predicted probabilities in [0, 1]
 * @param y binary outcomes (0 or 1)
 * @returns Brier score in [0, 1]
 */
export function brier(p: number[], y: (0 | 1)[]): number {
  if (p.length !== y.length) {
    throw new RangeError("p and y must have the same length");
  }
  let sum = 0;
  for (let i = 0; i < p.length; i++) {
    const pi = p[i];
    const yi = y[i];
    if (pi === undefined || yi === undefined) continue;
    const diff = pi - yi;
    sum += diff * diff;
  }
  return sum / p.length;
}

/**
 * Brier skill score: normalized Brier score relative to base-rate predictor.
 * BrierSkill(p, y) = 1 - Brier(p, y) / Brier(base_rate, y)
 *
 * Base rate is mean(y).
 * - Perfect predictor (Brier = 0): skill = 1
 * - Base-rate predictor (Brier = base_rate * (1 - base_rate)): skill = 0
 * - Worse than base rate: skill < 0
 *
 * @param p predicted probabilities in [0, 1]
 * @param y binary outcomes (0 or 1)
 * @returns Brier skill score
 */
export function brierSkill(p: number[], y: (0 | 1)[]): number {
  const br = brier(p, y);

  // Base rate Brier score
  let ySum = 0;
  for (let i = 0; i < y.length; i++) {
    const yi = y[i];
    if (yi !== undefined) ySum += yi;
  }
  const baseRate = ySum / y.length;
  const baseBrier = baseRate * (1 - baseRate);

  if (baseBrier === 0) {
    // All outcomes are the same; perfect prediction = 1, any other = -inf or undefined
    // Return 0 to be safe
    return br === 0 ? 1 : 0;
  }

  return 1 - br / baseBrier;
}

export interface ReliabilityBin {
  lo: number;
  hi: number;
  n: number;
  meanP: number;
  meanY: number;
}

/**
 * Compute reliability diagram bins.
 *
 * @param p predicted probabilities in [0, 1]
 * @param y binary outcomes (0 or 1)
 * @param bins number of bins (default 10)
 * @param strategy "uniform" (equal-width) or "quantile" (equal-count)
 * @returns array of bin statistics
 */
export function reliabilityBins(
  p: number[],
  y: (0 | 1)[],
  bins: number = 10,
  strategy: "uniform" | "quantile" = "uniform"
): ReliabilityBin[] {
  if (p.length !== y.length) {
    throw new RangeError("p and y must have the same length");
  }

  const n = p.length;
  const result: ReliabilityBin[] = [];

  if (strategy === "uniform") {
    // Equal-width bins
    const binWidth = 1 / bins;
    for (let b = 0; b < bins; b++) {
      const lo = b * binWidth;
      const hi = (b + 1) * binWidth;

      let count = 0;
      let sumP = 0;
      let sumY = 0;
      for (let i = 0; i < n; i++) {
        const pi = p[i];
        const yi = y[i];
        if (pi === undefined || yi === undefined) continue;
        const inBin = b < bins - 1 ? pi >= lo && pi < hi : pi >= lo && pi <= hi;
        if (inBin) {
          count++;
          sumP += pi;
          sumY += yi;
        }
      }

      if (count > 0) {
        result.push({
          lo,
          hi,
          n: count,
          meanP: sumP / count,
          meanY: sumY / count,
        });
      }
    }
  } else {
    // Equal-count (quantile) bins
    const sorted = Array.from({ length: n }, (_, i) => ({
      p: p[i],
      y: y[i],
      idx: i,
    }))
      .filter((item) => item.p !== undefined && item.y !== undefined)
      .sort((a, b) => {
        const ap = a.p;
        const bp = b.p;
        if (ap === undefined || bp === undefined) return 0;
        return ap - bp;
      });

    const binSize = Math.ceil(sorted.length / bins);
    for (let b = 0; b < bins; b++) {
      const start = b * binSize;
      const end = Math.min(start + binSize, sorted.length);

      if (start >= sorted.length) break;

      const binItems = sorted.slice(start, end);
      const firstItem = binItems[0];
      const lastItem = binItems[binItems.length - 1];
      if (!firstItem || !lastItem || firstItem.p === undefined || lastItem.p === undefined) continue;

      const lo = firstItem.p;
      const hi = lastItem.p;

      let sumP = 0;
      let sumY = 0;
      for (const item of binItems) {
        if (item.p !== undefined) sumP += item.p;
        if (item.y !== undefined) sumY += item.y;
      }

      result.push({
        lo,
        hi,
        n: binItems.length,
        meanP: sumP / binItems.length,
        meanY: sumY / binItems.length,
      });
    }
  }

  return result;
}

/**
 * Expected Calibration Error (ECE): average absolute deviation between
 * predicted and observed frequencies across reliability bins.
 *
 * ECE = sum_bin ( |bin| / n * |meanP - meanY| )
 *
 * @param p predicted probabilities in [0, 1]
 * @param y binary outcomes (0 or 1)
 * @param bins number of bins (default 10)
 * @returns ECE score in [0, 1]
 */
export function expectedCalibrationError(
  p: number[],
  y: (0 | 1)[],
  bins: number = 10
): number {
  const binStats = reliabilityBins(p, y, bins, "uniform");
  const n = p.length;

  let sumWeightedError = 0;
  for (const bin of binStats) {
    const error = Math.abs(bin.meanP - bin.meanY);
    const weight = bin.n / n;
    sumWeightedError += weight * error;
  }

  return sumWeightedError;
}
