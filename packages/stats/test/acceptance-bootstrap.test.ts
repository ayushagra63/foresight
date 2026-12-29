// ACCEPTANCE TEST (brief 4.4), hashed in docs/acceptance.sha256.
import { describe, expect, it } from "vitest";
import { clusterBootstrap } from "../src/bootstrap.ts";
import { makeRng } from "../src/rng.ts";

type Cluster = number[];
const meanOfMeans = (cs: Cluster[]) => cs.reduce((s, c) => s + c.reduce((a, b) => a + b, 0) / c.length, 0) / cs.length;

function coverage(gen: (seed: number) => { clusters: Cluster[]; truth: number }, method: "bca" | "percentile", seeds = 1000) {
  let hit = 0, usedBca = 0;
  for (let s = 0; s < seeds; s++) {
    const { clusters, truth } = gen(s);
    const r = clusterBootstrap({ clusters, statistic: meanOfMeans, resamples: 2000, conf: 0.95, method, seed: 10_000 + s });
    if (r.lo <= truth && truth <= r.hi) hit++;
    if (r.method === "bca") usedBca++;
  }
  return { cov: hit / seeds, usedBca };
}

const normalClusters = (n: number) => (seed: number) => {
  const rng = makeRng(seed);
  const clusters = Array.from({ length: n }, () => { const t = 1 + rng.normal(); return [0, 1, 2].map(() => t + rng.normal()); });
  return { clusters, truth: 1 };
};
const lognormalClusters = (n: number) => (seed: number) => {
  const rng = makeRng(seed);
  const clusters = Array.from({ length: n }, () => { const t = Math.exp(rng.normal()); return [0, 1, 2].map(() => t + 0.5 * rng.normal()); });
  return { clusters, truth: Math.exp(0.5) };
};

describe("bootstrap acceptance (1,000 seeds, nominal 95%)", () => {
  it("BCa really runs (no silent fallback) and covers >= 94% on 60 normal clusters", () => {
    const r = coverage(normalClusters(60), "bca");
    console.log(`BCa normal(60): coverage ${r.cov}, BCa used in ${r.usedBca}/1000`);
    expect(r.usedBca).toBe(1000);
    expect(r.cov).toBeGreaterThanOrEqual(0.94);
    expect(r.cov).toBeLessThanOrEqual(0.97); // not "passing" by being too wide
  }, 120_000);

  it("on symmetric data BCa is about as wide as percentile (median width ratio within 10%)", () => {
    const ratios: number[] = [];
    for (let s = 0; s < 200; s++) {
      const { clusters } = normalClusters(60)(s);
      const b = clusterBootstrap({ clusters, statistic: meanOfMeans, resamples: 2000, conf: 0.95, method: "bca", seed: s });
      const p = clusterBootstrap({ clusters, statistic: meanOfMeans, resamples: 2000, conf: 0.95, method: "percentile", seed: s });
      ratios.push((b.hi - b.lo) / (p.hi - p.lo));
    }
    ratios.sort((a, b) => a - b);
    const med = ratios[100]!;
    console.log(`BCa/percentile median width ratio (normal, 60 clusters): ${med.toFixed(3)}`);
    expect(Math.abs(med - 1)).toBeLessThan(0.1);
  }, 120_000);

  it("percentile covers >= 94% on 60 normal clusters", () => {
    const r = coverage(normalClusters(60), "percentile");
    console.log(`percentile normal(60): coverage ${r.cov}`);
    expect(r.cov).toBeGreaterThanOrEqual(0.94);
  }, 120_000);

  it("on skewed (lognormal) clusters BCa is no worse than percentile", () => {
    const b = coverage(lognormalClusters(60), "bca"), p = coverage(lognormalClusters(60), "percentile");
    console.log(`lognormal(60): BCa ${b.cov}, percentile ${p.cov}`);
    expect(b.cov).toBeGreaterThanOrEqual(p.cov - 0.005);
    // KNOWN GAP (D14): both methods undercover (~0.92) on heavily skewed clusters.
    // Reported, not asserted, until the M4 analyzer adopts a fix (bootstrap-t or a log scale).
    if (b.cov < 0.94) console.log(`KNOWN GAP D14: skewed-cluster coverage ${b.cov} < 0.94`);
  }, 240_000);

  it("reports (does not assert) small-sample coverage at 10 clusters, the fixture's size", () => {
    const b = coverage(normalClusters(10), "bca"), p = coverage(normalClusters(10), "percentile");
    console.log(`SMALL n=10 clusters: BCa ${b.cov}, percentile ${p.cov}`);
    expect(b.cov).toBeGreaterThan(0.5);
  }, 120_000);
});
