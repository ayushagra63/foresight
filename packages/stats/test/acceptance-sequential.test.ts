// ACCEPTANCE TEST (brief 4.4, 6.7), hashed in docs/acceptance.sha256.
import { describe, expect, it } from "vitest";
import { BernoulliCusum, BettingCS } from "../src/sequential.ts";
import { DtACI } from "../src/dtaci.ts";
import { makeRng } from "../src/rng.ts";

describe("betting confidence sequence (alpha = 0.05)", () => {
  it.each([0.02, 0.1, 0.5])("time-uniform coverage >= 94%% over 1,000 seeds x 500 steps, p = %f", (p) => {
    let everMissed = 0;
    for (let s = 0; s < 1000; s++) {
      const rng = makeRng(s), cs = new BettingCS({ alpha: 0.05, gridSize: 200 });
      for (let t = 0; t < 500; t++) {
        cs.update(rng.bernoulli(p) ? 1 : 0);
        const { lo, hi } = cs.interval();
        if (p < lo || p > hi) { everMissed++; break; }
      }
    }
    console.log(`CS p=${p}: ever-missed ${everMissed}/1000`);
    expect(everMissed / 1000).toBeLessThanOrEqual(0.06);
  }, 120_000);

  it("is useful: width at t = 500 is below 0.25 (p = 0.5) and 0.15 (p = 0.1), and intervals are nested", () => {
    for (const [p, maxW] of [[0.5, 0.25], [0.1, 0.15]] as const) {
      const rng = makeRng(77), cs = new BettingCS({ alpha: 0.05, gridSize: 1000 });
      let prev = { lo: 0, hi: 1 }, w20 = 1;
      for (let t = 1; t <= 500; t++) {
        cs.update(rng.bernoulli(p) ? 1 : 0);
        const i = cs.interval();
        expect(i.lo).toBeGreaterThanOrEqual(prev.lo - 1e-12);
        expect(i.hi).toBeLessThanOrEqual(prev.hi + 1e-12);
        prev = i;
        if (t === 20) w20 = i.hi - i.lo;
      }
      console.log(`CS p=${p}: width t=20 ${w20.toFixed(3)}, t=500 ${(prev.hi - prev.lo).toFixed(3)}`);
      expect(prev.hi - prev.lo).toBeLessThan(maxW);
    }
  });

  it("drift alarm (brief 6.7: CS OR CUSUM): fires within 2,000 steps of a 0.01 -> 0.10 shift in >= 90% of seeds, false alarms <= 5%", () => {
    // The CS bounds the average since the start, so alone it is slow on a sudden shift
    // (reported below, not asserted); the CUSUM is the sudden-shift detector. See D15.
    let firedEither = 0, firedCsOnly = 0, falseAlarms = 0;
    for (let s = 0; s < 300; s++) {
      const rng = makeRng(s), cs = new BettingCS({ alpha: 0.05, gridSize: 200 }), cu = new BernoulliCusum({ p0: 0.01, p1: 0.1, h: 8 });
      let either = false, csFired = false;
      for (let t = 0; t < 2000; t++) {
        const x = rng.bernoulli(t < 200 ? 0.01 : 0.1) ? 1 : 0;
        cs.update(x);
        const cuAlarm = cu.update(x).alarm;
        if (t >= 200 && cs.exceeds(0.05)) csFired = true;
        if (t >= 200 && (cuAlarm || cs.exceeds(0.05))) either = true;
        if (either && csFired) break;
      }
      if (either) firedEither++;
      if (csFired) firedCsOnly++;
    }
    for (let s = 0; s < 1000; s++) {
      const rng = makeRng(50_000 + s), cs = new BettingCS({ alpha: 0.05, gridSize: 200 }), cu = new BernoulliCusum({ p0: 0.01, p1: 0.1, h: 8 });
      for (let t = 0; t < 1000; t++) {
        const x = rng.bernoulli(0.01) ? 1 : 0;
        cs.update(x);
        if (cu.update(x).alarm || cs.exceeds(0.05)) { falseAlarms++; break; }
      }
    }
    console.log(`drift alarm: CS-or-CUSUM fired ${firedEither}/300, CS alone ${firedCsOnly}/300, false alarms ${falseAlarms}/1000`);
    expect(firedEither / 300).toBeGreaterThanOrEqual(0.9);
    expect(falseAlarms / 1000).toBeLessThanOrEqual(0.05);
  }, 120_000);
});

describe("Bernoulli CUSUM (p0 = 0.01, p1 = 0.10, h = 8)", () => {
  it("hand-computed steps", () => {
    const c = new BernoulliCusum({ p0: 0.01, p1: 0.1, h: 8 });
    const up = Math.log(0.1 / 0.01), down = Math.log(0.9 / 0.99);
    expect(c.update(1).s).toBeCloseTo(up, 10);
    expect(c.update(0).s).toBeCloseTo(up + down, 10);
    c.reset();
    expect(c.update(0).s).toBe(0);
  });

  it("false alarms <= 10% over 1,000 steps; median detection delay <= 100 steps", () => {
    let fa = 0;
    const delays: number[] = [];
    for (let s = 0; s < 1000; s++) {
      const rng = makeRng(s), c = new BernoulliCusum({ p0: 0.01, p1: 0.1, h: 8 });
      for (let t = 0; t < 1000; t++) if (c.update(rng.bernoulli(0.01) ? 1 : 0).alarm) { fa++; break; }
      const c2 = new BernoulliCusum({ p0: 0.01, p1: 0.1, h: 8 });
      for (let t = 0; t < 2000; t++) if (c2.update(rng.bernoulli(0.1) ? 1 : 0).alarm) { delays.push(t + 1); break; }
    }
    delays.sort((a, b) => a - b);
    const med = delays[Math.floor(delays.length / 2)] ?? Infinity;
    console.log(`CUSUM: false alarms ${fa}/1000, median delay ${med}, detected ${delays.length}/1000`);
    expect(fa / 1000).toBeLessThanOrEqual(0.1);
    expect(med).toBeLessThanOrEqual(100);
  });
});

describe("DtACI (Gibbs & Candes 2022): next() gives alpha_t, update(beta_t) where a miss is beta_t < alpha_t", () => {
  function run(seed: number, shifted: boolean, alpha: number) {
    const rng = makeRng(seed), d = new DtACI({ alpha });
    const miss: number[] = [];
    for (let t = 0; t < 6000; t++) {
      const a = d.next();
      const u = rng.next();
      const score = shifted && t >= 3000 ? Math.sqrt(u) : u; // after the shift, scores run high
      const beta = 1 - score; // largest alpha that still covers this score under the original calibration
      miss.push(beta < a ? 1 : 0);
      d.update(beta);
    }
    const rate = (from: number, to: number) => miss.slice(from, to).reduce((x, y) => x + y, 0) / (to - from);
    return { all: rate(0, 6000), last: rate(4000, 6000) };
  }

  it("long-run miss rate tracks alpha on a stationary stream (|rate - alpha| < 0.01 in >= 95% of 200 seeds)", () => {
    let ok = 0;
    for (let s = 0; s < 200; s++) if (Math.abs(run(s, false, 0.1).all - 0.1) < 0.01) ok++;
    console.log(`DtACI stationary: ${ok}/200 seeds within 0.01`);
    expect(ok / 200).toBeGreaterThanOrEqual(0.95);
  });

  it("recovers after a distribution shift (last 2,000 steps within 0.02 of alpha in >= 95% of 200 seeds)", () => {
    let ok = 0;
    for (let s = 0; s < 200; s++) if (Math.abs(run(s, true, 0.05).last - 0.05) < 0.02) ok++;
    console.log(`DtACI shifted: ${ok}/200 seeds within 0.02 over the last 2,000 steps`);
    expect(ok / 200).toBeGreaterThanOrEqual(0.95);
  });
});
