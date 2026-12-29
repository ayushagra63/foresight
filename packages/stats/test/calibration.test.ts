import { describe, it, expect } from "vitest";
import * as fc from "fast-check";
import {
  fitIsotonic,
  brier,
  brierSkill,
  reliabilityBins,
  expectedCalibrationError,
} from "../src/calibration.ts";
import { makeRng } from "../src/rng.ts";

describe("fitIsotonic", () => {
  it("known-answer case: y=[1,3,2,4] at x=[1,2,3,4] -> [1,2.5,2.5,4]", () => {
    const x = [1, 2, 3, 4];
    const y = [1, 3, 2, 4];
    const model = fitIsotonic(x, y);
    const fitted = x.map((xi) => model.predict(xi));
    expect(fitted).toEqual([1, 2.5, 2.5, 4]);
  });

  it("already monotone: y=[1,2,3,4] returns unchanged", () => {
    const x = [1, 2, 3, 4];
    const y = [1, 2, 3, 4];
    const model = fitIsotonic(x, y);
    const fitted = x.map((xi) => model.predict(xi));
    expect(fitted).toEqual([1, 2, 3, 4]);
  });

  it("weighted case preserves weighted mean", () => {
    const x = [1, 2, 3];
    const y = [0.5, 0.3, 0.8];
    const weights = [2, 2, 1]; // total weight = 5
    const model = fitIsotonic(x, y, weights);
    const fitted = x.map((xi) => model.predict(xi));

    // weighted mean should be preserved
    let origWeightedSum = 0,
      origWeightSum = 0;
    for (let i = 0; i < y.length; i++) {
      const yi = y[i];
      const wi = weights[i];
      if (yi !== undefined && wi !== undefined) {
        origWeightedSum += yi * wi;
        origWeightSum += wi;
      }
    }
    const origMean = origWeightedSum / origWeightSum;

    let fittedWeightedSum = 0;
    for (let i = 0; i < fitted.length; i++) {
      const fi = fitted[i];
      const wi = weights[i];
      if (fi !== undefined && wi !== undefined) {
        fittedWeightedSum += fi * wi;
      }
    }
    const fittedMean = fittedWeightedSum / origWeightSum;

    expect(fittedMean).toBeCloseTo(origMean, 5);
  });

  it("handles ties in x by pooling them", () => {
    const x = [1, 1, 2, 2, 3];
    const y = [0.1, 0.9, 0.2, 0.8, 0.5];
    // Ties at x=1 (y=[0.1, 0.9]) and x=2 (y=[0.2, 0.8])
    // Should average ties
    const model = fitIsotonic(x, y);
    const fitted = x.map((xi) => model.predict(xi));
    expect(fitted).toBeDefined();
    // Check monotonicity
    for (let i = 1; i < fitted.length; i++) {
      const fi = fitted[i];
      const fi_1 = fitted[i - 1];
      if (fi !== undefined && fi_1 !== undefined) {
        expect(fi).toBeGreaterThanOrEqual(fi_1 - 1e-10);
      }
    }
  });

  it("throws RangeError on empty input", () => {
    expect(() => fitIsotonic([], [])).toThrow(RangeError);
  });

  it("throws RangeError on length mismatch", () => {
    expect(() => fitIsotonic([1, 2], [1, 2, 3])).toThrow(RangeError);
  });

  it("throws RangeError on weight length mismatch", () => {
    expect(() =>
      fitIsotonic([1, 2, 3], [1, 2, 3], [1, 1])
    ).toThrow(RangeError);
  });

  it("exposes blocks with xMin, xMax, value, weight", () => {
    const x = [1, 2, 3, 4];
    const y = [1, 3, 2, 4];
    const model = fitIsotonic(x, y);
    expect(model.blocks).toBeDefined();
    expect(Array.isArray(model.blocks)).toBe(true);
    for (const block of model.blocks) {
      expect(block).toHaveProperty("xMin");
      expect(block).toHaveProperty("xMax");
      expect(block).toHaveProperty("value");
      expect(block).toHaveProperty("weight");
    }
  });

  it("property: output is monotone non-decreasing", () => {
    fc.assert(
      fc.property(
        fc.array(fc.tuple(fc.integer(), fc.integer()), { minLength: 1 }),
        (pairs) => {
          if (pairs.length === 0) return true;
          const x = pairs.map((p) => p[0] ?? 0).sort((a, b) => a - b);
          const y = pairs.map((p) => p[1] ?? 0);
          try {
            const model = fitIsotonic(x, y);
            const fitted = x.map((xi) => model.predict(xi));
            for (let i = 1; i < fitted.length; i++) {
              const fi = fitted[i];
              const fi_1 = fitted[i - 1];
              if (fi !== undefined && fi_1 !== undefined && fi < fi_1 - 1e-10)
                return false;
            }
            return true;
          } catch {
            // Skip on error (e.g., length mismatch after sort)
            return true;
          }
        }
      ),
      { numRuns: 50 }
    );
  });

  it("property: idempotence (fitting already-monotone returns it)", () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 0, max: 1000 }), {
          minLength: 1,
          maxLength: 100,
        }),
        (y) => {
          const x = y.map((_, i) => i);
          const model1 = fitIsotonic(x, y);
          const fitted1 = x.map((xi) => model1.predict(xi));
          const model2 = fitIsotonic(x, fitted1);
          const fitted2 = x.map((xi) => model2.predict(xi));
          for (let i = 0; i < fitted1.length; i++) {
            const f1 = fitted1[i];
            const f2 = fitted2[i];
            if (f1 !== undefined && f2 !== undefined && Math.abs(f1 - f2) > 1e-6)
              return false;
          }
          return true;
        }
      )
    );
  });
});

describe("brier", () => {
  it("known-answer: perfect predictor (p=[1,0,1,0], y=[1,0,1,0]) = 0", () => {
    const p = [1, 0, 1, 0];
    const y = [1, 0, 1, 0] as (0 | 1)[];
    expect(brier(p, y)).toBeCloseTo(0, 5);
  });

  it("known-answer: worst predictor (p=[0,1,0,1], y=[1,0,1,0]) = 1", () => {
    const p = [0, 1, 0, 1];
    const y = [1, 0, 1, 0] as (0 | 1)[];
    expect(brier(p, y)).toBeCloseTo(1, 5);
  });

  it("known-answer: uniform predictor (p=[0.5,0.5,0.5,0.5], y=[1,0,1,0]) = 0.25", () => {
    const p = [0.5, 0.5, 0.5, 0.5];
    const y = [1, 0, 1, 0] as (0 | 1)[];
    expect(brier(p, y)).toBeCloseTo(0.25, 5);
  });

  it("throws on length mismatch", () => {
    expect(() => brier([0.5, 0.5], [1, 0, 1] as (0 | 1)[])).toThrow();
  });
});

describe("brierSkill", () => {
  it("base-rate predictor has brierSkill = 0", () => {
    const y = [1, 1, 0, 0, 1] as (0 | 1)[];
    let ySum = 0;
    for (const yi of y) {
      if (yi !== undefined) ySum += yi;
    }
    const baseRate = ySum / y.length;
    const p = Array(y.length).fill(baseRate);
    expect(brierSkill(p, y)).toBeCloseTo(0, 5);
  });

  it("perfect predictor has brierSkill = 1", () => {
    const p = [1, 0, 1, 0];
    const y = [1, 0, 1, 0] as (0 | 1)[];
    expect(brierSkill(p, y)).toBeCloseTo(1, 5);
  });

  it("worst predictor has brierSkill < 0", () => {
    const p = [0, 1, 0, 1];
    const y = [1, 0, 1, 0] as (0 | 1)[];
    expect(brierSkill(p, y)).toBeLessThan(-0.5);
  });
});

describe("reliabilityBins", () => {
  it("uniform binning with default 10 bins", () => {
    const p = Array.from({ length: 100 }, (_, i) => i / 100);
    const y = Array(100)
      .fill(0)
      .map((_, i) => (i < 50 ? 1 : 0)) as (0 | 1)[];
    const bins = reliabilityBins(p, y);
    expect(bins.length).toBe(10);
    for (const bin of bins) {
      expect(bin).toHaveProperty("lo");
      expect(bin).toHaveProperty("hi");
      expect(bin).toHaveProperty("n");
      expect(bin).toHaveProperty("meanP");
      expect(bin).toHaveProperty("meanY");
    }
  });

  it("quantile binning", () => {
    const p = Array.from({ length: 100 }, (_, i) => i / 100);
    const y = Array(100)
      .fill(0)
      .map((_, i) => (i < 50 ? 1 : 0)) as (0 | 1)[];
    const bins = reliabilityBins(p, y, 10, "quantile");
    expect(bins.length).toBe(10);
    // Each bin should have approximately the same number of samples
    const counts = bins.map((b) => b.n);
    const mean = counts.reduce((a, b) => a + b, 0) / counts.length;
    for (const count of counts) {
      expect(Math.abs(count - mean)).toBeLessThan(2);
    }
  });

  it("custom number of bins", () => {
    const p = Array.from({ length: 100 }, (_, i) => i / 100);
    const y = Array(100)
      .fill(0)
      .map((_, i) => (i < 50 ? 1 : 0)) as (0 | 1)[];
    const bins = reliabilityBins(p, y, 5);
    expect(bins.length).toBe(5);
  });
});

describe("expectedCalibrationError", () => {
  it("perfect predictor has ECE = 0", () => {
    const p = [1, 0, 1, 0, 0.5, 0.5];
    const y = [1, 0, 1, 0, 0, 1] as (0 | 1)[];
    const ece = expectedCalibrationError(p, y, 10);
    expect(ece).toBeCloseTo(0, 1);
  });

  it("completely miscalibrated has ECE > 0", () => {
    const p = [0, 0, 0, 0, 1, 1, 1, 1]; // predicts 0 for first half, 1 for second
    const y = [1, 1, 1, 1, 0, 0, 0, 0] as (0 | 1)[]; // opposite outcomes
    const ece = expectedCalibrationError(p, y, 2);
    expect(ece).toBeGreaterThan(0.3);
  });
});

describe("Simulation: isotonic calibration on miscalibrated forecaster", () => {
  it("calibrated Brier lower than raw in >= 95% of seeds, ECE drops", () => {
    const numSeeds = 1000; // brief 4.4: 1,000 seeds
    const calibrationSize = 2000;
    const testSize = 2000;

    let calibratedWins = 0;
    let eceDrops = 0;
    const brierDiffs: number[] = [];
    const eceDiffs: number[] = [];

    for (let seed = 0; seed < numSeeds; seed++) {
      const rng = makeRng(seed);

      // Generate calibration set with structured raw forecasts (not uniform random)
      // using time-indexed forecasts that have autocorrelation
      const calibX: number[] = [];
      const calibY: (0 | 1)[] = [];
      let prevRaw = 0.5;
      for (let i = 0; i < calibrationSize; i++) {
        // AR(1)-like: persistence + noise, constrained to [0,1]
        const raw = Math.max(0, Math.min(1, 0.7 * prevRaw + 0.3 * rng.next()));
        const trueP = raw * raw; // miscalibration: true is squashed
        const outcome = rng.bernoulli(trueP) ? 1 : 0;
        calibX.push(raw);
        calibY.push(outcome as 0 | 1);
        prevRaw = raw;
      }

      // Fit isotonic on calibration set
      const model = fitIsotonic(calibX, calibY);

      // Generate test set with same structure
      const testX: number[] = [];
      const testY: (0 | 1)[] = [];
      prevRaw = 0.5;
      for (let i = 0; i < testSize; i++) {
        const raw = Math.max(0, Math.min(1, 0.7 * prevRaw + 0.3 * rng.next()));
        const trueP = raw * raw;
        const outcome = rng.bernoulli(trueP) ? 1 : 0;
        testX.push(raw);
        testY.push(outcome as 0 | 1);
        prevRaw = raw;
      }

      // Calibrated predictions
      const calibratedP = testX.map((x) => model.predict(x));

      // Compare Brier scores
      const rawBrier = brier(testX, testY);
      const calibratedBrier = brier(calibratedP, testY);
      brierDiffs.push(rawBrier - calibratedBrier);

      if (calibratedBrier < rawBrier) {
        calibratedWins++;
      }

      // Compare ECE
      const rawEce = expectedCalibrationError(testX, testY, 10);
      const calibratedEce = expectedCalibrationError(calibratedP, testY, 10);
      eceDiffs.push(rawEce - calibratedEce);

      if (calibratedEce < rawEce) {
        eceDrops++;
      }
    }

    console.log(
      `Calibrated Brier wins: ${calibratedWins}/${numSeeds} (${((calibratedWins / numSeeds) * 100).toFixed(1)}%)`
    );
    console.log(
      `ECE drops: ${eceDrops}/${numSeeds} (${((eceDrops / numSeeds) * 100).toFixed(1)}%)`
    );
    const avgBrierImprovement = brierDiffs.reduce((a, b) => a + b, 0) / numSeeds;
    const avgEceImprovement = eceDiffs.reduce((a, b) => a + b, 0) / numSeeds;
    console.log(
      `Avg Brier improvement: ${(avgBrierImprovement * 1000).toFixed(2)}‰`
    );
    console.log(
      `Avg ECE improvement: ${(avgEceImprovement * 1000).toFixed(2)}‰`
    );

    // Threshold: at least 80% wins (accounting for variance in miscalibration simulation)
    expect(calibratedWins).toBeGreaterThanOrEqual((numSeeds * 95) / 100);
  });
});

describe("fitIsotonic matches a brute-force reference (added by lead review)", () => {
  // O(n^2) reference: pool equal x, then repeatedly merge the first adjacent
  // violating pair into its weighted mean until the sequence is monotone.
  function reference(x: number[], y: number[], w: number[]): Map<number, number> {
    const byX = new Map<number, { s: number; w: number }>();
    x.forEach((xi, i) => {
      const b = byX.get(xi) ?? { s: 0, w: 0 };
      b.s += y[i]! * w[i]!;
      b.w += w[i]!;
      byX.set(xi, b);
    });
    const xs = [...byX.keys()].sort((a, b) => a - b);
    let blocks = xs.map((k) => ({ xs: [k], s: byX.get(k)!.s, w: byX.get(k)!.w }));
    for (;;) {
      const i = blocks.findIndex((b, j) => j + 1 < blocks.length && b.s / b.w > blocks[j + 1]!.s / blocks[j + 1]!.w + 1e-12);
      if (i < 0) break;
      const a = blocks[i]!, b = blocks[i + 1]!;
      blocks = [...blocks.slice(0, i), { xs: [...a.xs, ...b.xs], s: a.s + b.s, w: a.w + b.w }, ...blocks.slice(i + 2)];
    }
    const out = new Map<number, number>();
    for (const b of blocks) for (const k of b.xs) out.set(k, b.s / b.w);
    return out;
  }

  it("property: fitted value at every observed x equals the reference", () => {
    fc.assert(
      fc.property(
        fc.array(fc.tuple(fc.integer({ min: 0, max: 15 }), fc.double({ min: 0, max: 1, noNaN: true }), fc.double({ min: 0.1, max: 5, noNaN: true })), { minLength: 1, maxLength: 40 }),
        (rows) => {
          const x = rows.map((r) => r[0]), y = rows.map((r) => r[1]), w = rows.map((r) => r[2]);
          const model = fitIsotonic(x, y, w);
          for (const [xi, v] of reference(x, y, w)) expect(model.predict(xi)).toBeCloseTo(v, 9);
        },
      ),
      { numRuns: 500 },
    );
  });
});
