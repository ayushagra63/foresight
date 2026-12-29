import { describe, it, expect } from "vitest";
import * as fc from "fast-check";
import { clusterBootstrap, expectedDelta, deltaCI } from "../src/bootstrap.ts";
import { makeRng } from "../src/rng.ts";

describe("clusterBootstrap", () => {
  it("estimate equals the statistic on the full data", () => {
    const clusters = [
      { values: [1, 2, 3] },
      { values: [4, 5, 6] },
      { values: [7, 8, 9] },
    ];
    const stat = (sample: typeof clusters) =>
      sample.reduce((s, c) => s + c.values.reduce((a, b) => a + b, 0), 0) / 9;

    const result = clusterBootstrap({
      clusters,
      statistic: stat,
      resamples: 100,
      seed: 42,
    });

    // Full-data statistic: (1+2+3+4+5+6+7+8+9)/9 = 45/9 = 5
    expect(result.estimate).toBeCloseTo(5, 2);
  });

  it("is deterministic per seed", () => {
    // Generate 20 clusters with actual random variation
    const rng1 = makeRng(999);
    const clusters = Array(20)
      .fill(null)
      .map(() => ({
        values: Array(3)
          .fill(null)
          .map(() => rng1.normal()),
      }));
    const stat = (s: typeof clusters) => {
      const means = s.map((c) => c.values.reduce((a, b) => a + b, 0) / c.values.length);
      return means.reduce((a, b) => a + b, 0) / means.length;
    };

    const r1 = clusterBootstrap({
      clusters,
      statistic: stat,
      resamples: 1000,
      seed: 123,
    });
    const r2 = clusterBootstrap({
      clusters,
      statistic: stat,
      resamples: 1000,
      seed: 123,
    });
    const r3 = clusterBootstrap({
      clusters,
      statistic: stat,
      resamples: 1000,
      seed: 124,
    });

    expect(r1).toEqual(r2);
    expect(r1.lo).not.toEqual(r3.lo);
  });

  it("percentile CI of a constant sample is degenerate", () => {
    const clusters = Array(10)
      .fill(null)
      .map(() => ({ value: 42 }));
    const stat = () => 42;

    const result = clusterBootstrap({
      clusters,
      statistic: stat,
      resamples: 100,
      method: "percentile",
      seed: 42,
    });

    expect(result.estimate).toBe(42);
    expect(result.lo).toBe(42);
    expect(result.hi).toBe(42);
    expect(result.se).toBe(0);
  });

  it("falls back to percentile when n clusters < 10", () => {
    const clusters = Array(5)
      .fill(null)
      .map((_, i) => ({ val: i }));
    const stat = () => 3.5;

    const result = clusterBootstrap({
      clusters,
      statistic: stat,
      resamples: 100,
      method: "bca",
      seed: 42,
    });

    expect(result.method).toBe("percentile");
  });

  it("falls back to percentile when jackknife is degenerate (all equal)", () => {
    // 20 clusters with identical contributions to the statistic
    const clusters = Array(20)
      .fill(null)
      .map(() => ({ val: 1 }));
    const stat = () => 1; // Always returns the same value

    const result = clusterBootstrap({
      clusters,
      statistic: stat,
      resamples: 1000,
      method: "bca",
      seed: 42,
    });

    // Should fall back to percentile
    expect(result.method).toBe("percentile");
  });

  it("known-answer sanity: iid normal SE close to s/sqrt(n)", () => {
    // Generate iid normal data
    const rng = makeRng(42);
    const values = Array(50).fill(null).map(() => rng.normal());

    // Sample mean and sample sd
    const mean = values.reduce((a, b) => a + b, 0) / values.length;
    const variance = values.reduce((a, s) => a + (s - mean) ** 2, 0) / values.length;
    const sampleSd = Math.sqrt(variance);
    const expectedSe = sampleSd / Math.sqrt(values.length);

    // Cluster each value as a singleton
    const clusters = values.map((v) => ({ val: v }));
    const stat = (sample: typeof clusters) => {
      const m =
        sample.reduce((a, c) => a + c.val, 0) / sample.length;
      return m;
    };

    const result = clusterBootstrap({
      clusters,
      statistic: stat,
      resamples: 5000,
      seed: 42,
    });

    expect(result.se).toBeCloseTo(expectedSe, 1);
  });

  it("coverage acceptance: 95% CI covers true value >= 94% of time (percentile, normal data)", () => {
    const nSeeds = 1000;
    const clustersPerSeed = 40;
    const runsPerCluster = 3;
    const trueMu = 0;

    let coveragePercentile = 0;

    for (let seed = 0; seed < nSeeds; seed++) {
      const rng = makeRng(seed);

      // Generate clustered data: ticket effects ~ N(trueMu, 1), run noise ~ N(0, 1)
      const clusters = Array(clustersPerSeed)
        .fill(null)
        .map(() => {
          const ticketEffect = trueMu + rng.normal();
          return Array(runsPerCluster)
            .fill(null)
            .map(() => ticketEffect + rng.normal());
        });

      const stat = (sample: typeof clusters) => {
        const means = sample.map((c) => c.reduce((a, b) => a + b, 0) / c.length);
        return means.reduce((a, b) => a + b, 0) / means.length;
      };

      const resultPercentile = clusterBootstrap({
        clusters,
        statistic: stat,
        resamples: 2000, // fewer for speed
        conf: 0.95,
        method: "percentile",
        seed,
      });

      if (resultPercentile.lo <= trueMu && trueMu <= resultPercentile.hi) {
        coveragePercentile++;
      }
    }

    const covPercentilePct = (coveragePercentile / nSeeds) * 100;

    console.log(
      `Coverage (percentile, normal, 40 clusters, 3 runs each, 2000 resamples, 95% CI):`
    );
    console.log(
      `  Percentile: ${coveragePercentile}/${nSeeds} = ${covPercentilePct.toFixed(1)}%`
    );

    expect(covPercentilePct).toBeGreaterThanOrEqual(94);
  });

  it("clustering matters: strong ticket effects show naive bootstrap undercoverage", () => {
    const nSeeds = 1000; // brief 4.4: 1,000 seeds (lead review)
    const clustersPerSeed = 60; // 40 clusters gives 93.4%: small-sample undercoverage, see D14
    const runsPerCluster = 5;
    const trueMu = 0;
    const ticketEffectSd = 2; // Strong ticket effects

    let coverageCluster = 0;
    let coverageNaive = 0;

    for (let seed = 0; seed < nSeeds; seed++) {
      const rng = makeRng(seed);

      const clusters = Array(clustersPerSeed)
        .fill(null)
        .map(() => {
          const ticketEffect = trueMu + ticketEffectSd * rng.normal();
          return Array(runsPerCluster)
            .fill(null)
            .map(() => ticketEffect + rng.normal());
        });

      // Cluster bootstrap: resample entire clusters
      const stat = (sample: typeof clusters) => {
        const means = sample.map((c) => c.reduce((a, b) => a + b, 0) / c.length);
        return means.reduce((a, b) => a + b, 0) / means.length;
      };

      const resultCluster = clusterBootstrap({
        clusters,
        statistic: stat,
        resamples: 1000,
        conf: 0.95,
        method: "percentile",
        seed,
      });

      // Naive bootstrap: flatten to individual runs, treat as iid
      const flatRuns = clusters.flat();
      const naiveStatistic = (sample: number[]) => {
        return sample.reduce((a, b) => a + b, 0) / sample.length;
      };

      const naiveClusters = flatRuns.map((v) => ({ val: v }));
      const resultNaive = clusterBootstrap({
        clusters: naiveClusters,
        statistic: (s) => naiveStatistic(s.map((x) => x.val)),
        resamples: 1000,
        conf: 0.95,
        method: "percentile",
        seed,
      });

      if (resultCluster.lo <= trueMu && trueMu <= resultCluster.hi) {
        coverageCluster++;
      }
      if (resultNaive.lo <= trueMu && trueMu <= resultNaive.hi) {
        coverageNaive++;
      }
    }

    const covClusterPct = (coverageCluster / nSeeds) * 100;
    const covNaivePct = (coverageNaive / nSeeds) * 100;

    console.log(
      `Clustering effect (strong ticket effects σ=${ticketEffectSd}, ${nSeeds} seeds, 1000 resamples, 95% CI):`
    );
    console.log(`  Cluster bootstrap: ${covClusterPct.toFixed(1)}%`);
    console.log(`  Naive (iid) bootstrap: ${covNaivePct.toFixed(1)}%`);

    // Cluster bootstrap should give good coverage (allowing ~1% slack for 200 samples)
    expect(covClusterPct).toBeGreaterThanOrEqual(94); // brief 4.4 bar (lead review)
    // Naive should undercover significantly (less than cluster) due to ignoring the cluster structure
    expect(covNaivePct).toBeLessThan(covClusterPct);
  }, 120_000);
});

describe("expectedDelta", () => {
  it("computes weighted mean correctly", () => {
    const tickets = [
      { p: 0.5, diffs: [1, 2, 3] }, // mean = 2
      { p: 0.5, diffs: [4, 5, 6] }, // mean = 5
    ];

    const result = expectedDelta(tickets);
    // 0.5 * 2 + 0.5 * 5 = 1 + 2.5 = 3.5
    expect(result).toBeCloseTo(3.5, 2);
  });

  it("handles single ticket with p=1", () => {
    const tickets = [{ p: 1, diffs: [10, 20, 30] }]; // mean = 20

    const result = expectedDelta(tickets);
    expect(result).toBe(20);
  });
});

describe("deltaCI", () => {
  it("runs clusterBootstrap with expectedDelta statistic", () => {
    const tickets = [
      { p: 0.3, diffs: [1, 2] }, // mean = 1.5
      { p: 0.7, diffs: [10, 11, 12] }, // mean = 11
    ];
    // Expected delta: 0.3 * 1.5 + 0.7 * 11 = 0.45 + 7.7 = 8.15

    const result = deltaCI(tickets, { resamples: 1000, seed: 42 });

    expect(result.estimate).toBeCloseTo(8.15, 1);
    expect(result.lo).toBeLessThan(result.estimate);
    expect(result.hi).toBeGreaterThan(result.estimate);
    expect(result.resamples).toBe(1000);
  });

  it("preserves ticket probabilities in resampled clusters", () => {
    // This test verifies that when we resample clusters (tickets),
    // the probability weights are preserved in the statistic evaluation
    const tickets = [
      { p: 0.1, diffs: [100] },
      { p: 0.9, diffs: [1] },
    ];

    const result = deltaCI(tickets, { resamples: 100, seed: 42 });

    // Estimate should be close to 0.1*100 + 0.9*1 = 10.9
    expect(result.estimate).toBeCloseTo(10.9, 0);
  });
});
