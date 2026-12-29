// M3 acceptance, live part: "On the fixture, the forecaster produces F1, F2 and F4 (or semantic matches)".
// Hashed in docs/acceptance.sha256; change it only on purpose, then re-hash.
//
// Needs real model output. It replays fixtures/todo-app/cassettes/m3-forecast/ when that exists; with
// FORESIGHT_LIVE=1 it records the cassette first, signed in like the host's Claude Code (D19) or with
// ANTHROPIC_API_KEY if set. With neither, it is skipped and reported as pending, never passed.

import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { areaProfile, changedFiles, familyPrior, mineHistory } from "@foresight/history";
import { agentModel, cassetteModel, designSpecificIdentifiers, forecast, llmJudge, matchForecasts } from "../src/index.ts";

const FIX = join(dirname(fileURLToPath(import.meta.url)), "../../../fixtures/todo-app");
const CASSETTE = join(FIX, "cassettes/m3-forecast");
const LIVE = process.env.FORESIGHT_LIVE === "1";
const KEY = process.env.ANTHROPIC_API_KEY ? { apiKey: process.env.ANTHROPIC_API_KEY } : {};
const ready = existsSync(CASSETTE) || LIVE;
const tmp = mkdtempSync(join(tmpdir(), "fs-m3-live-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe("M3 forecaster on the golden fixture", () => {
  it.skipIf(!ready)("forecasts F1, F2 and F4 (strong semantic matches), world-neutral, 8-15 tickets, 4+ families (PENDING without a cassette or FORESIGHT_LIVE=1)", async () => {
    const repo = join(tmp, "todo");
    execFileSync(process.execPath, [join(FIX, "scripts/build-repo.mjs"), repo], { stdio: "pipe" });
    const a = readFileSync(join(FIX, "designs/A.patch"), "utf8");
    const b = readFileSync(join(FIX, "designs/B.patch"), "utf8");
    const t0 = JSON.parse(readFileSync(join(FIX, "tickets/T0.json"), "utf8"));
    const h = mineHistory(repo);
    const profile = areaProfile(h, [...new Set([...changedFiles(a), ...changedFiles(b)])]);
    const prior = familyPrior(h, profile, { horizonDays: 90 });
    const designIds = designSpecificIdentifiers(repo, { A: a, B: b }, JSON.stringify(t0));
    const inner = LIVE ? agentModel({ ...KEY, role: "forecaster", maxBudgetUsd: 2 }) : undefined;
    const model = cassetteModel(CASSETTE, inner);

    const f = await forecast({ profile, prior, change: { ticket: { title: t0.title, story: t0.story, acceptance: t0.acceptance }, patches: { A: a, B: b } }, model, designIds });
    expect(f.ok, f.reason).toBe(true);
    expect(f.tickets.length).toBeGreaterThanOrEqual(8);
    expect(f.tickets.length).toBeLessThanOrEqual(15);
    expect(new Set(f.tickets.map((t) => t.family)).size).toBeGreaterThanOrEqual(4);
    expect(f.calibrated).toBe(false);
    for (const t of f.tickets) for (const id of designIds) expect(JSON.stringify(t)).not.toMatch(new RegExp(`\\b${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`));

    const judge = llmJudge(cassetteModel(CASSETTE, LIVE ? agentModel({ ...KEY, role: "judge", maxBudgetUsd: 1 }) : undefined));
    const truth = ["F1", "F2", "F4"].map((id) => JSON.parse(readFileSync(join(FIX, `tickets/${id}.json`), "utf8")));
    const m = await matchForecasts(f.tickets, truth.map((t) => ({ id: t.id, subject: t.title, body: [t.story, ...t.acceptance].join("\n"), files: [] })), judge);
    for (const t of truth) expect(m.find((x) => x.realId === t.id)?.tier, `${t.id} "${t.title}"`).toBe("strong");
  }, 600_000);
});
