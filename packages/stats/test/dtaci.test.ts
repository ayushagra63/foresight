import { describe, it, expect } from "vitest";
import { makeRng } from "../src/rng.ts";
import { DtACI } from "../src/dtaci.ts";

describe("DtACI - Dynamically-tuned Adaptive Conformal Inference", () => {
  it("should construct without throwing", () => {
    expect(() => {
      new DtACI({ alpha: 0.05 });
    }).not.toThrow();
  });

  describe("Stationary stream convergence", () => {
    it("should converge to target alpha on stationary stream", () => {
      const alpha = 0.1;
      const seed = 42;
      const rng = makeRng(seed);
      const dtaci = new DtACI({ alpha });
      const streamLength = 5000;

      let totalMisses = 0;
      for (let t = 0; t < streamLength; t++) {
        const alphaT = dtaci.next();
        const u = rng.next();
        const beta = 1 - u; // largest alpha that covers this observation
        if (beta < alphaT) totalMisses++;
        dtaci.update(beta);
      }

      const empiricalAlpha = totalMisses / streamLength;
      console.log(
        `Stationary stream: target alpha=${alpha}, empirical=${empiricalAlpha.toFixed(4)}`
      );

      expect(Math.abs(empiricalAlpha - alpha)).toBeLessThan(0.02);
    });
  });

  describe("Distribution shift and recovery", () => {
    it("should adapt after a distribution shift", () => {
      const alpha = 0.05;
      const seed = 123;
      const rng = makeRng(seed);
      const dtaci = new DtACI({ alpha });
      const streamLength = 5000;
      const shift = 2500;

      let totalMisses = 0;
      let missesBefore = 0;
      let missesAfter = 0;

      for (let t = 0; t < streamLength; t++) {
        const alphaT = dtaci.next();
        const u = rng.next();
        // Shift: uniform -> sqrt(uniform) makes scores run higher, misses occur more
        const score = t < shift ? u : Math.sqrt(u);
        const beta = 1 - score;
        if (beta < alphaT) {
          totalMisses++;
          if (t < shift) missesBefore++;
          else missesAfter++;
        }
        dtaci.update(beta);
      }

      const rateAfter = missesAfter / (streamLength - shift);
      console.log(`After shift: miss rate=${rateAfter.toFixed(4)}`);
      // After shift, should not exceed alpha by much
      expect(rateAfter).toBeLessThan(alpha + 0.05);
    });
  });

  describe("Next alpha selection", () => {
    it("should return valid alpha values in [0, 1]", () => {
      const alpha = 0.05;
      const dtaci = new DtACI({ alpha });

      for (let t = 0; t < 100; t++) {
        const alphaT = dtaci.next();
        expect(alphaT).toBeGreaterThan(0);
        expect(alphaT).toBeLessThanOrEqual(1);
      }
    });
  });

  describe("Custom parameters", () => {
    it("should accept custom gammas", () => {
      const dtaci = new DtACI({
        alpha: 0.05,
        gammas: [0.001, 0.01, 0.1],
      });

      expect(() => {
        for (let t = 0; t < 100; t++) {
          dtaci.next();
          dtaci.update(0.5);
        }
      }).not.toThrow();
    });
  });
});
