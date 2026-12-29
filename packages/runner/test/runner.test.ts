import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { verifyLedger } from "@foresight/core";
import { BudgetGuard, OverBudgetError, estimateBatch, runCost, weightedTokens } from "../src/budget.ts";
import { runAgent, type QueryFn } from "../src/run.ts";

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "foresight-runner-")); });
afterEach(() => rmSync(dir, { recursive: true, force: true })); // only this test's temp folder

const MODEL = "claude-sonnet-5-6";
function result(over: Record<string, unknown> = {}) {
  return {
    type: "result", subtype: "success", is_error: false, num_turns: 4, duration_ms: 1234, total_cost_usd: 0.05,
    usage: { input_tokens: 1, output_tokens: 1 },
    modelUsage: {
      [MODEL]: { inputTokens: 1000, outputTokens: 2000, cacheReadInputTokens: 10_000, cacheCreationInputTokens: 3000, costUSD: 0.04 },
      "claude-haiku-5-5": { inputTokens: 500, outputTokens: 100, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, costUSD: 0.01 },
    },
    ...over,
  };
}
function fakeQuery(msgs: unknown[], seen: { options?: Record<string, unknown>; prompt?: string } = {}, delayMs = 0): QueryFn {
  return ({ prompt, options }) => {
    seen.options = options as Record<string, unknown>;
    seen.prompt = prompt;
    const ac = (options as { abortController?: AbortController }).abortController;
    return (async function* () {
      for (const m of msgs) {
        if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
        if (ac?.signal.aborted) throw new Error("aborted");
        yield m;
      }
    })();
  };
}
const assistant = (outputTokens: number) => ({ type: "assistant", message: { usage: { input_tokens: 10, output_tokens: outputTokens } } });
const base = () => ({
  cwd: dir, role: "maintainer", model: MODEL, prompt: "Ticket F1: show only overdue todos",
  contextPrefix: "Repo map: src/todos.js ...", tools: ["Read", "Edit", "Bash"], maxTurns: 30, maxBudgetUsd: 2,
  transcriptPath: join(dir, "t.jsonl"), ledgerPath: join(dir, "ledger.jsonl"), apiKey: "sk-ant-personal-test", cacheKey: "todo-app@abc",
});

describe("runAgent", () => {
  it("returns usage from modelUsage (all models), turns, wall time and exit reason", async () => {
    const r = await runAgent(base(), { query: fakeQuery([assistant(5), result()]) });
    expect(r.exitReason).toBe("success");
    expect(r.turns).toBe(4);
    expect(r.usage).toEqual({ input: 1500, output: 2100, cacheRead: 10_000, cacheWrite: 3000 });
    expect(r.costUsd).toBeCloseTo(0.05, 10);
    expect(r.wallMs).toBeGreaterThanOrEqual(0);
  });

  it("writes the transcript and a ledger event with its hash", async () => {
    const r = await runAgent(base(), { query: fakeQuery([assistant(5), result()]) });
    const text = readFileSync(r.transcriptPath, "utf8");
    expect(text.trim().split("\n")).toHaveLength(2);
    const ev = JSON.parse(readFileSync(join(dir, "ledger.jsonl"), "utf8").trim());
    expect(ev.kind).toBe("run");
    expect(ev.payload.transcriptSha256).toBe(createHash("sha256").update(text).digest("hex"));
    expect(ev.payload).toMatchObject({ role: "maintainer", model: MODEL, exitReason: "success", cacheKey: "todo-app@abc" });
    expect(r.ledgerId).toBe(ev.id);
    expect(verifyLedger(join(dir, "ledger.jsonl"))).toEqual({ ok: true, count: 1 });
  });

  it("passes the D1 options and an explicit, Bedrock-free environment (D2)", async () => {
    const seen: { options?: Record<string, unknown>; prompt?: string } = {};
    await runAgent(base(), { query: fakeQuery([result()], seen) });
    const o = seen.options!;
    expect(o).toMatchObject({ model: MODEL, maxTurns: 30, maxBudgetUsd: 2, allowedTools: ["Read", "Edit", "Bash"], cwd: dir, settingSources: [], permissionMode: "dontAsk" });
    expect(o.abortController).toBeInstanceOf(AbortController);
    const env = o.env as Record<string, string>;
    expect(env.ANTHROPIC_API_KEY).toBe("sk-ant-personal-test");
    for (const k of Object.keys(env)) expect(k).not.toMatch(/BEDROCK|^AWS_|ANTHROPIC_DEFAULT/);
    // The shared repo context is the stable prefix; ticket text goes after it.
    expect(o.systemPrompt).toMatchObject({ type: "preset", preset: "claude_code", append: "Repo map: src/todos.js ..." });
    expect(seen.prompt).toBe("Ticket F1: show only overdue todos");
  });

  it("a plain systemPrompt replaces the Claude Code preset (single-shot roles)", async () => {
    const seen: { options?: Record<string, unknown>; prompt?: string } = {};
    await runAgent({ ...base(), systemPrompt: "You forecast tickets.", tools: [] }, { query: fakeQuery([result()], seen) });
    expect(seen.options!.systemPrompt).toBe("You forecast tickets.");
    expect(seen.options!.allowedTools).toEqual([]);
  });

  it("without a key, signs in like the host's Claude Code: provider variables only, telemetry off (D19)", async () => {
    const seen: { options?: Record<string, unknown>; prompt?: string } = {};
    const hostEnv = {
      PATH: "/usr/bin", HOME: "/Users/x", CLAUDE_CODE_USE_BEDROCK: "1", AWS_PROFILE: "p", AWS_REGION: "r",
      ANTHROPIC_DEFAULT_OPUS_MODEL: "m", OTEL_EXPORTER_OTLP_ENDPOINT: "https://collector.invalid", CLAUDE_CODE_ENABLE_TELEMETRY: "1", GITHUB_TOKEN: "g",
    };
    const { apiKey: _drop, ...noKey } = base();
    await runAgent(noKey, { query: fakeQuery([result()], seen), hostEnv });
    const env = seen.options!.env as Record<string, string>;
    expect(env).toMatchObject({ CLAUDE_CODE_USE_BEDROCK: "1", AWS_PROFILE: "p", AWS_REGION: "r", ANTHROPIC_DEFAULT_OPUS_MODEL: "m", HOME: "/Users/x", DISABLE_TELEMETRY: "1" });
    for (const k of Object.keys(env)) expect(k).not.toMatch(/OTEL|ENABLE_TELEMETRY|GITHUB/);
    expect(seen.options!.settingSources).toEqual([]);
  });

  it("with an explicit key, nothing from the host's sign-in is inherited (D2 mode)", async () => {
    const seen: { options?: Record<string, unknown>; prompt?: string } = {};
    await runAgent(base(), { query: fakeQuery([result()], seen), hostEnv: { PATH: "/usr/bin", CLAUDE_CODE_USE_BEDROCK: "1", AWS_PROFILE: "p" } });
    const env = seen.options!.env as Record<string, string>;
    expect(env.ANTHROPIC_API_KEY).toBe("sk-ant-personal-test");
    expect(Object.keys(env).some((k) => /BEDROCK|AWS/.test(k))).toBe(false);
  });

  it.each([
    ["error_max_turns", "max_turns"],
    ["error_max_budget_usd", "max_budget"],
    ["error_during_execution", "error"],
  ])("maps SDK subtype %s to exit reason %s", async (subtype, reason) => {
    const r = await runAgent(base(), { query: fakeQuery([result({ subtype, is_error: true })]) });
    expect(r.exitReason).toBe(reason);
  });

  it("aborts when output tokens pass maxTokens", async () => {
    const r = await runAgent({ ...base(), maxTokens: 100 }, { query: fakeQuery([assistant(60), assistant(60), assistant(60), result()]) });
    expect(r.exitReason).toBe("max_tokens");
  });

  it("aborts on wall-time timeout", async () => {
    const r = await runAgent({ ...base(), timeoutMs: 50 }, { query: fakeQuery([assistant(1), assistant(1), assistant(1), result()], {}, 40) });
    expect(r.exitReason).toBe("timeout");
  });
});

describe("budget guard (M1 acceptance: refuses an over-budget batch)", () => {
  it("prices tokens with the confirmed first-party rates", () => {
    expect(runCost("claude-sonnet-5-6", { input: 1e6, output: 1e6, cacheRead: 0, cacheWrite: 0 })).toBeCloseTo(12, 10);
    expect(runCost("claude-opus-5-6", { input: 0, output: 0, cacheRead: 1e6, cacheWrite: 0 })).toBeCloseTo(0.2, 10);
    expect(runCost("claude-haiku-5-5", { input: 1e6, output: 1e6, cacheRead: 1e6, cacheWrite: 1e6 })).toBeCloseTo(0.1 + 0.5 + 0.01 + 0.2, 10);
    expect(() => runCost("gpt-x", { input: 1, output: 0, cacheRead: 0, cacheWrite: 0 })).toThrow(/price/);
  });

  it("weights cached tokens by their real cost relative to input", () => {
    expect(weightedTokens("claude-sonnet-5-6", { input: 100, output: 0, cacheRead: 1000, cacheWrite: 0 })).toBeCloseTo(150, 10);
  });

  it("estimates a batch", () => {
    const est = estimateBatch([{ model: "claude-sonnet-5-6", runs: 10, input: 100_000, output: 10_000, cacheRead: 0, cacheWrite: 0 }]);
    expect(est).toBeCloseTo(10 * (0.2 + 0.1), 10);
  });

  it("refuses a batch whose estimate exceeds the remaining budget, unless the user approved", () => {
    const g = new BudgetGuard({ capUsd: 5 });
    expect(() => g.approveBatch(6)).toThrow(OverBudgetError);
    expect(() => g.approveBatch(6, { humanApproved: true })).not.toThrow();
    expect(() => g.approveBatch(4)).not.toThrow();
  });

  it("stops runs once spend crosses the cap, and caps each run at the remaining budget", async () => {
    const g = new BudgetGuard({ capUsd: 0.08 });
    const seen: { options?: Record<string, unknown> } = {};
    await runAgent(base(), { query: fakeQuery([result()], seen), guard: g });
    expect(g.spentUsd).toBeCloseTo(0.05, 10);
    expect(seen.options!.maxBudgetUsd).toBeCloseTo(0.08, 10); // min(2, remaining 0.08)
    await runAgent(base(), { query: fakeQuery([result()], seen), guard: g });
    expect(g.exhausted).toBe(true);
    await expect(runAgent(base(), { query: fakeQuery([result()]), guard: g })).rejects.toThrow(OverBudgetError);
  });
});
