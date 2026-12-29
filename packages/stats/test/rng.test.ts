import { describe, expect, it } from "vitest";
import { makeRng } from "../src/rng.ts";

describe("makeRng", () => {
  it("is deterministic per seed and differs across seeds", () => {
    const a = makeRng(42), b = makeRng(42), c = makeRng(43);
    const sa = Array.from({ length: 5 }, () => a.next());
    expect(Array.from({ length: 5 }, () => b.next())).toEqual(sa);
    expect(Array.from({ length: 5 }, () => c.next())).not.toEqual(sa);
  });

  it("next() is in [0, 1) with mean near 0.5", () => {
    const r = makeRng(1);
    let s = 0;
    for (let i = 0; i < 100_000; i++) {
      const x = r.next();
      expect(x >= 0 && x < 1).toBe(true);
      s += x;
    }
    expect(Math.abs(s / 100_000 - 0.5)).toBeLessThan(0.005);
  });

  it("int(n) covers 0..n-1 uniformly", () => {
    const r = makeRng(7), counts = [0, 0, 0, 0];
    for (let i = 0; i < 40_000; i++) counts[r.int(4)]!++;
    for (const c of counts) expect(Math.abs(c - 10_000)).toBeLessThan(400);
  });

  it("normal() has mean 0 and sd 1", () => {
    const r = makeRng(9), n = 100_000;
    let s = 0, s2 = 0;
    for (let i = 0; i < n; i++) { const z = r.normal(); s += z; s2 += z * z; }
    expect(Math.abs(s / n)).toBeLessThan(0.02);
    expect(Math.abs(Math.sqrt(s2 / n - (s / n) ** 2) - 1)).toBeLessThan(0.02);
  });

  it("bernoulli(p) has rate p", () => {
    const r = makeRng(3);
    let k = 0;
    for (let i = 0; i < 100_000; i++) if (r.bernoulli(0.3)) k++;
    expect(Math.abs(k / 100_000 - 0.3)).toBeLessThan(0.006);
  });
});
