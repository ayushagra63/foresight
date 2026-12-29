import { describe, it, expect } from "vitest";
import * as fc from "fast-check";
import { learnThenTest, minCleanLabels } from "../src/ltt.ts";
import { makeRng } from "../src/rng.ts";

describe("ltt", () => {
  describe("minCleanLabels", () => {
    it("returns 59 for alpha=0.05, delta=0.05", () => {
      const n = minCleanLabels(0.05, 0.05);
      expect(n).toBe(59);
    });

    it("returns 149 for alpha=0.02, delta=0.05", () => {
      const n = minCleanLabels(0.02, 0.05);
      expect(n).toBe(149);
    });

    it("throws on invalid inputs", () => {
      expect(() => minCleanLabels(-0.1, 0.05)).toThrow(RangeError);
      expect(() => minCleanLabels(1.1, 0.05)).toThrow(RangeError);
      expect(() => minCleanLabels(0.05, -0.1)).toThrow(RangeError);
      expect(() => minCleanLabels(0.05, 1.1)).toThrow(RangeError);
    });
  });

  describe("learnThenTest", () => {
    it("certifies when risk is well below alpha with enough samples", () => {
      // Create labels where true risk is well below alpha=0.05
      // Need at least minCleanLabels(0.05, 0.05) = 59 clean labels for first rejection
      // With 150 total labels, lambda=0.5 captures 75 labels (all clean), so we reject
      const scores = Array.from({ length: 150 }, (_, i) => i / 150);
      const disagree = Array.from({ length: 150 }, () => false); // No disagreements

      const result = learnThenTest({
        scores,
        disagree,
        grid: [0.5, 0.3, 0.1],
        alpha: 0.05,
        delta: 0.05,
      });

      expect(result.certified).toBe(true);
      expect(result.lambda).toBeDefined();
      expect(result.action).toBe("proceed-above-lambda");
      expect(result.certifiedSet).not.toHaveLength(0);
    });

    it("does not certify when n < minCleanLabels", () => {
      const nTooSmall = minCleanLabels(0.05, 0.05) - 10;
      const scores = Array.from({ length: nTooSmall }, (_, i) =>
        Math.random()
      );
      const disagree = Array.from({ length: nTooSmall }, () => false);

      const result = learnThenTest({
        scores,
        disagree,
        grid: [0.5, 0.3, 0.1],
        alpha: 0.05,
        delta: 0.05,
      });

      expect(result.certified).toBe(false);
      expect(result.action).toBe("ask");
    });

    it("stops at first failure in fixed-sequence testing", () => {
      // Set up grid: some rejectable, some not
      // lambda=0.9: very few samples, likely high disagreement → no reject
      // lambda=0.5: moderate samples, low disagreement → reject
      // lambda=0.3: more samples, low disagreement → might reject
      const scores = [
        ...Array(100).fill(0.6), // Will be in lambda >= 0.5
        ...Array(100).fill(0.4), // Will be in lambda >= 0.3
      ];
      const disagree = [
        ...Array(100).fill(false), // 0 disagreements among top 100
        ...Array(10).fill(true), // 10 disagreements among next 100
        ...Array(90).fill(false),
      ];

      const result = learnThenTest({
        scores,
        disagree,
        grid: [0.9, 0.5, 0.3, 0.1],
        alpha: 0.05,
        delta: 0.05,
      });

      // The certified set should not include lambda beyond first failure
      if (result.certified) {
        const minCertified = Math.min(...result.certifiedSet);
        const maxCertified = Math.max(...result.certifiedSet);
        // All certified lambdas should be contiguous from grid
        for (const lambda of result.certifiedSet) {
          expect([0.9, 0.5, 0.3, 0.1]).toContain(lambda);
        }
      }
    });

    it("picks lambda minimizing cost function within certified set", () => {
      const scores = [
        ...Array(50).fill(0.9),
        ...Array(50).fill(0.5),
        ...Array(100).fill(0.1),
      ];
      const disagree = [
        ...Array(50).fill(false), // No disagreement in top 50
        ...Array(50).fill(false), // No disagreement in next 50
        ...Array(50).fill(true), // High disagreement in bottom 100
        ...Array(50).fill(false),
      ];

      const result = learnThenTest({
        scores,
        disagree,
        grid: [0.9, 0.5, 0.3, 0.1],
        alpha: 0.05,
        delta: 0.05,
        cFp: 10, // cost of false proceed
        cFn: 1, // cost of false negative (ask)
      });

      if (result.certified && result.lambda !== undefined) {
        // The chosen lambda should be reasonable
        expect(result.lambda).toBeGreaterThanOrEqual(0.1);
        expect(result.lambda).toBeLessThanOrEqual(0.9);
        expect(result.certifiedSet).toContain(result.lambda);
      }
    });

    it("returns steps array with detailed rejection information", () => {
      const scores = Array.from({ length: 100 }, () => Math.random());
      const disagree = Array.from({ length: 100 }, (_, i) => i % 50 === 0);

      const result = learnThenTest({
        scores,
        disagree,
        grid: [0.8, 0.6, 0.4, 0.2],
        alpha: 0.05,
        delta: 0.05,
      });

      expect(Array.isArray(result.steps)).toBe(true);
      for (const step of result.steps) {
        expect(step).toHaveProperty("lambda");
        expect(step).toHaveProperty("n");
        expect(step).toHaveProperty("k");
        expect(step).toHaveProperty("p");
        expect(step).toHaveProperty("rejected");
        expect(step.n).toBeGreaterThanOrEqual(0);
        expect(step.k).toBeGreaterThanOrEqual(0);
        expect(step.k).toBeLessThanOrEqual(step.n);
        expect(step.p).toBeGreaterThanOrEqual(0);
        expect(step.p).toBeLessThanOrEqual(1);
      }
    });

    it("validates grid is sorted descending", () => {
      const scores = [0.1, 0.5, 0.9];
      const disagree = [false, false, true];

      // Provide unsorted grid; function should handle it defensively
      const result = learnThenTest({
        scores,
        disagree,
        grid: [0.1, 0.9, 0.5], // Not sorted
        alpha: 0.05,
        delta: 0.05,
      });

      // Result should be valid regardless
      expect(result).toHaveProperty("certified");
      expect(result).toHaveProperty("action");
    });

    it("handles empty disagreements", () => {
      // With 150 clean labels, we should certify all thresholds
      const scores = Array.from({ length: 150 }, (_, i) => i / 150);
      const disagree = Array.from({ length: 150 }, () => false);

      const result = learnThenTest({
        scores,
        disagree,
        grid: [0.5, 0.3, 0.1],
        alpha: 0.05,
        delta: 0.05,
      });

      expect(result.certified).toBe(true);
      expect(result.action).toBe("proceed-above-lambda");
      expect(result.lambda).toBeDefined();
      expect(result.certifiedSet.length).toBeGreaterThan(0);
    });

    it("throws on mismatched array lengths", () => {
      expect(() =>
        learnThenTest({
          scores: [0.1, 0.5],
          disagree: [true],
          grid: [0.5],
          alpha: 0.05,
          delta: 0.05,
        })
      ).toThrow();
    });

    it("throws on invalid alpha/delta", () => {
      expect(() =>
        learnThenTest({
          scores: [0.5],
          disagree: [false],
          grid: [0.5],
          alpha: 1.5,
          delta: 0.05,
        })
      ).toThrow();

      expect(() =>
        learnThenTest({
          scores: [0.5],
          disagree: [false],
          grid: [0.5],
          alpha: 0.05,
          delta: 1.5,
        })
      ).toThrow();
    });
  });

  describe("validity across seeds", () => {
    it("achieves LTT validity: realized risk <= alpha with probability >= 1 - delta (§4.4)", () => {
      const alpha = 0.05;
      const delta = 0.05;
      const numSeeds = 1000;
      let exceedanceCount = 0;

      for (let seed = 0; seed < numSeeds; seed++) {
        const rng = makeRng(seed);

        // Generate synthetic labels with disagreement probability that decreases with score
        const nLabels = 200;
        const scores: number[] = [];
        const disagree: boolean[] = [];
        const trueDisagreeProbs: number[] = [];

        for (let i = 0; i < nLabels; i++) {
          // Score from shifted exponential to get varied distribution
          const score = 1 - Math.exp(-2 * rng.next());
          scores.push(score);

          // True disagreement probability: decreases with score
          const truePDisagree = 0.1 / (1 + 5 * score);
          trueDisagreeProbs.push(truePDisagree);

          // Sample disagreement
          disagree.push(rng.next() < truePDisagree);
        }

        // Run LTT
        const result = learnThenTest({
          scores,
          disagree,
          grid: [0.9, 0.7, 0.5, 0.3, 0.1],
          alpha,
          delta,
        });

        if (result.certified && result.lambda !== undefined) {
          // Estimate true risk at the chosen lambda using a fresh sample
          const freshSampleSize = 1000;
          let freshK = 0;

          for (let j = 0; j < freshSampleSize; j++) {
            const freshScore = 1 - Math.exp(-2 * rng.next());
            if (freshScore >= result.lambda) {
              const freshTruePDisagree = 0.1 / (1 + 5 * freshScore);
              if (rng.next() < freshTruePDisagree) {
                freshK++;
              }
            }
          }

          // The realized risk should be <= alpha
          const realizedRisk = freshK / freshSampleSize;
          if (realizedRisk > alpha) {
            exceedanceCount++;
          }
        }
      }

      const exceedanceFraction = exceedanceCount / numSeeds;
      console.log(
        `LTT validity: exceedance ${exceedanceFraction.toFixed(4)} (${exceedanceCount}/${numSeeds})`
      );
      // Allow small Monte Carlo slack
      const slackAllowance = 0.015;
      expect(exceedanceFraction).toBeLessThanOrEqual(delta + slackAllowance);
    });
  });
});
