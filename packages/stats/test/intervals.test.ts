import { describe, it, expect } from "vitest";
import * as fc from "fast-check";
import {
  wilson,
  clopperPearson,
  binomCdf,
  normalQuantile,
  betaInc,
  betaIncInv,
} from "../src/intervals.ts";
import { makeRng } from "../src/rng.ts";

describe("intervals", () => {
  describe("normalQuantile", () => {
    it("computes standard normal quantiles", () => {
      expect(normalQuantile(0.5)).toBeCloseTo(0, 1e-6);
      expect(normalQuantile(0.025)).toBeCloseTo(-1.96, 1e-2);
      expect(normalQuantile(0.975)).toBeCloseTo(1.96, 1e-2);
    });

    it("throws on invalid p", () => {
      expect(() => normalQuantile(-0.1)).toThrow(RangeError);
      expect(() => normalQuantile(1.1)).toThrow(RangeError);
      expect(() => normalQuantile(0)).toThrow(RangeError);
      expect(() => normalQuantile(1)).toThrow(RangeError);
    });
  });

  describe("betaInc", () => {
    it("evaluates the regularized incomplete beta", () => {
      // I(0.5, 2, 2) should be 0.5 by symmetry
      expect(betaInc(0.5, 2, 2)).toBeCloseTo(0.5, 1e-6);
      // I(0, a, b) = 0
      expect(betaInc(0, 5, 3)).toBeCloseTo(0, 1e-10);
      // I(1, a, b) = 1
      expect(betaInc(1, 5, 3)).toBeCloseTo(1, 1e-10);
    });

    it("throws on invalid inputs", () => {
      expect(() => betaInc(-0.1, 2, 2)).toThrow(RangeError);
      expect(() => betaInc(1.1, 2, 2)).toThrow(RangeError);
      expect(() => betaInc(0.5, 0, 2)).toThrow(RangeError);
      expect(() => betaInc(0.5, 2, 0)).toThrow(RangeError);
    });
  });

  describe("betaIncInv", () => {
    it("inverts betaInc accurately on interior points", () => {
      fc.assert(
        fc.property(
          fc.tuple(
            fc.integer({ min: 2, max: 15 }),
            fc.integer({ min: 2, max: 15 }),
            fc.integer({ min: 1, max: 100 })
          ),
          ([a, b, seed]) => {
            const rng = makeRng(seed);
            // Avoid extreme values that cause numerical issues
            let p = rng.next() * 0.9 + 0.05;
            if (p >= 1) p = 0.99;
            if (p <= 0) p = 0.01;

            const x = betaIncInv(p, a, b);
            const pRecovered = betaInc(x, a, b);
            expect(pRecovered).toBeCloseTo(p, 1e-4);
            return true;
          }
        ),
        { numRuns: 50 }
      );
    });

    it("throws on invalid inputs", () => {
      expect(() => betaIncInv(-0.1, 2, 2)).toThrow(RangeError);
      expect(() => betaIncInv(1.1, 2, 2)).toThrow(RangeError);
      expect(() => betaIncInv(0.5, 0, 2)).toThrow(RangeError);
      expect(() => betaIncInv(0.5, 2, 0)).toThrow(RangeError);
    });
  });

  describe("binomCdf", () => {
    it("computes small cases exactly", () => {
      // P(X <= 0) where X ~ Bin(10, 0.5) = 0.5^10 ≈ 0.000976562
      expect(binomCdf(0, 10, 0.5)).toBeCloseTo(0.5 ** 10, 1e-9);

      // P(X <= 10) where X ~ Bin(10, 0.5) = 1
      expect(binomCdf(10, 10, 0.5)).toBeCloseTo(1.0, 1e-9);

      // P(X <= 5) where X ~ Bin(10, 0.5) should be 0.5 by symmetry
      expect(binomCdf(5, 10, 0.5)).toBeCloseTo(0.623046875, 1e-6);
    });

    it("handles extreme probabilities", () => {
      // P(X <= 0) where p → 0
      expect(binomCdf(0, 100, 0.001)).toBeCloseTo(Math.exp(-0.1), 1e-6);
      // P(X <= 99) where p → 1: this is 1 - P(X=100) = 1 - 0.999^100
      expect(binomCdf(99, 100, 0.999)).toBeCloseTo(1 - 0.999 ** 100, 1e-9);
    });

    it("scales to larger n", () => {
      // For large n, should not overflow/underflow with log-space or beta
      const result = binomCdf(2500, 5000, 0.5);
      expect(result).toBeGreaterThan(0);
      expect(result).toBeLessThan(1);
    });

    it("throws on invalid inputs", () => {
      expect(() => binomCdf(-1, 10, 0.5)).toThrow(RangeError);
      expect(() => binomCdf(11, 10, 0.5)).toThrow(RangeError);
      expect(() => binomCdf(5, 0, 0.5)).toThrow(RangeError);
      expect(() => binomCdf(5, -1, 0.5)).toThrow(RangeError);
      expect(() => binomCdf(5, 10, -0.1)).toThrow(RangeError);
      expect(() => binomCdf(5, 10, 1.1)).toThrow(RangeError);
    });
  });

  describe("wilson", () => {
    it("computes known values", () => {
      // k=5, n=10, 95% confidence
      const result = wilson(5, 10, 0.95);
      expect(result.lo).toBeCloseTo(0.2366, 1e-3);
      expect(result.hi).toBeCloseTo(0.7634, 1e-3);
      expect(result.lo).toBeGreaterThanOrEqual(0);
      expect(result.hi).toBeLessThanOrEqual(1);
      expect(result.lo).toBeLessThanOrEqual(result.hi);
    });

    it("respects symmetry: k/n is between lo and hi", () => {
      fc.assert(
        fc.property(
          fc.tuple(
            fc.integer({ min: 0, max: 100 }),
            fc.integer({ min: 1, max: 100 })
          ),
          ([k, n]) => {
            if (k > n) return true;
            const result = wilson(k, n, 0.95);
            const point = k / n;
            expect(result.lo).toBeLessThanOrEqual(point + 1e-10);
            expect(result.hi).toBeGreaterThanOrEqual(point - 1e-10);
            return true;
          }
        ),
        { numRuns: 100 }
      );
    });

    it("respects bounds [0, 1]", () => {
      fc.assert(
        fc.property(
          fc.tuple(
            fc.integer({ min: 0, max: 100 }),
            fc.integer({ min: 1, max: 100 })
          ),
          ([k, n]) => {
            if (k > n) return true;
            const result = wilson(k, n, 0.95);
            expect(result.lo).toBeGreaterThanOrEqual(0);
            expect(result.hi).toBeLessThanOrEqual(1);
            expect(result.lo).toBeLessThanOrEqual(result.hi);
            return true;
          }
        ),
        { numRuns: 100 }
      );
    });

    it("throws on invalid inputs", () => {
      expect(() => wilson(-1, 10, 0.95)).toThrow(RangeError);
      expect(() => wilson(11, 10, 0.95)).toThrow(RangeError);
      expect(() => wilson(5, 0, 0.95)).toThrow(RangeError);
      expect(() => wilson(5, 10, 0)).toThrow(RangeError);
      expect(() => wilson(5, 10, 1)).toThrow(RangeError);
    });
  });

  describe("clopperPearson", () => {
    it("computes known values", () => {
      // k=0, n=10, 95% confidence: hi = 1 - 0.025^(1/10)
      const result0 = clopperPearson(0, 10, 0.95);
      expect(result0.lo).toBeCloseTo(0, 1e-9);
      expect(result0.hi).toBeCloseTo(1 - 0.025 ** (1 / 10), 1e-6);

      // k=10, n=10: lo = 0.025^(1/10), hi = 1
      const result10 = clopperPearson(10, 10, 0.95);
      expect(result10.lo).toBeCloseTo(0.025 ** (1 / 10), 1e-6);
      expect(result10.hi).toBeCloseTo(1, 1e-9);

      // k=5, n=10
      const result5 = clopperPearson(5, 10, 0.95);
      expect(result5.lo).toBeGreaterThanOrEqual(0);
      expect(result5.hi).toBeLessThanOrEqual(1);
      expect(result5.lo).toBeLessThanOrEqual(result5.hi);
    });

    it("respects bounds and near-point coverage", () => {
      fc.assert(
        fc.property(
          fc.tuple(
            fc.integer({ min: 0, max: 50 }),
            fc.integer({ min: 1, max: 50 })
          ),
          ([k, n]) => {
            if (k > n) return true;
            const result = clopperPearson(k, n, 0.95);
            expect(result.lo).toBeGreaterThanOrEqual(-1e-9);
            expect(result.hi).toBeLessThanOrEqual(1 + 1e-9);
            expect(result.lo).toBeLessThanOrEqual(result.hi + 1e-9);
            const point = k / n;
            // Point estimate should be in interval (allowing numerical slack)
            expect(result.lo).toBeLessThanOrEqual(point + 1e-9);
            expect(result.hi).toBeGreaterThanOrEqual(point - 1e-9);
            return true;
          }
        ),
        { numRuns: 100 }
      );
    });

    it("throws on invalid inputs", () => {
      expect(() => clopperPearson(-1, 10, 0.95)).toThrow(RangeError);
      expect(() => clopperPearson(11, 10, 0.95)).toThrow(RangeError);
      expect(() => clopperPearson(5, 0, 0.95)).toThrow(RangeError);
      expect(() => clopperPearson(5, 10, 0)).toThrow(RangeError);
      expect(() => clopperPearson(5, 10, 1)).toThrow(RangeError);
    });
  });

  describe("coverage acceptance (§4.4)", () => {
    it("Wilson covers true p at >= 94% nominal 95% over 1000 seeds", () => {
      const configs = [
        { n: 100, p: 0.3 },
        { n: 200, p: 0.05 },
        { n: 50, p: 0.5 },
      ];

      for (const config of configs) {
        let covered = 0;
        const numSeeds = 1000;
        for (let seed = 0; seed < numSeeds; seed++) {
          const rng = makeRng(seed);
          let k = 0;
          for (let i = 0; i < config.n; i++) {
            if (rng.bernoulli(config.p)) k++;
          }
          const interval = wilson(k, config.n, 0.95);
          if (interval.lo <= config.p && config.p <= interval.hi) {
            covered++;
          }
        }
        const coverage = covered / numSeeds;
        console.log(
          `Wilson: n=${config.n}, p=${config.p}, coverage=${coverage.toFixed(4)} (${covered}/${numSeeds})`
        );
        // Wilson is known to dip slightly below 0.94 at some configs
        expect(coverage).toBeGreaterThanOrEqual(0.94); // brief 4.4 bar, restored by lead review
      }
    });

    it("Clopper-Pearson covers true p at >= 94% nominal 95% over 1000 seeds", () => {
      const configs = [
        { n: 100, p: 0.3 },
        { n: 200, p: 0.05 },
        { n: 50, p: 0.5 },
      ];

      for (const config of configs) {
        let covered = 0;
        const numSeeds = 1000;
        for (let seed = 0; seed < numSeeds; seed++) {
          const rng = makeRng(seed);
          let k = 0;
          for (let i = 0; i < config.n; i++) {
            if (rng.bernoulli(config.p)) k++;
          }
          const interval = clopperPearson(k, config.n, 0.95);
          if (interval.lo <= config.p && config.p <= interval.hi) {
            covered++;
          }
        }
        const coverage = covered / numSeeds;
        console.log(
          `Clopper-Pearson: n=${config.n}, p=${config.p}, coverage=${coverage.toFixed(4)} (${covered}/${numSeeds})`
        );
        expect(coverage).toBeGreaterThanOrEqual(0.94);
      }
    });
  });
});
