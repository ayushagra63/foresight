// One headless agent run through the Claude Agent SDK (D1, brief 4.3).
// - Option names checked against @anthropic-ai/claude-agent-sdk 0.3.358 sdk.d.ts.
// - Usage comes from result.modelUsage (every model the run called, nested agents
//   included); result.usage covers the main loop only.
// - The environment is explicit. With apiKey: childEnv() plus that key only (D2 mode). Without: the host's
//   Claude Code sign-in variables and nothing else, telemetry off (D19), so users pay through their own agent.
// - The shared repo context is appended to the system prompt (the stable,
//   cacheable prefix); the ticket text is the user prompt, after it.

import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { query as sdkQuery } from "@anthropic-ai/claude-agent-sdk";
import { agentAuthEnv, appendEvent, childEnv } from "@foresight/core";
import { BudgetGuard, OverBudgetError, type Usage } from "./budget.ts";

export type QueryFn = (p: { prompt: string; options: Record<string, unknown> }) => AsyncIterable<unknown>;

export type ExitReason = "success" | "max_turns" | "max_budget" | "max_tokens" | "timeout" | "error";

export interface RunSpec {
  cwd: string;
  role: string;
  model: string;
  prompt: string;
  /** Stable shared context (repo map, conventions, tool docs). */
  contextPrefix?: string;
  /** Replaces the Claude Code preset entirely (single-shot roles such as the forecaster and judge). */
  systemPrompt?: string;
  tools: string[];
  maxTurns: number;
  /** Output-token cap enforced by the runner (the SDK has no such option). */
  maxTokens?: number;
  maxBudgetUsd: number;
  timeoutMs?: number;
  transcriptPath: string;
  ledgerPath?: string;
  /** Explicit first-party key (D2 mode). Omit to sign in the way the host's Claude Code does (D19). */
  apiKey?: string;
  cacheKey?: string;
}

export interface RunResult {
  transcriptPath: string;
  usage: Usage;
  costUsd: number;
  turns: number;
  wallMs: number;
  exitReason: ExitReason;
  ledgerId?: string;
}

const SUBTYPE: Record<string, ExitReason> = {
  success: "success",
  error_max_turns: "max_turns",
  error_max_budget_usd: "max_budget",
  error_during_execution: "error",
  error_max_structured_output_retries: "error",
};

interface ModelUsageRow { inputTokens?: number; outputTokens?: number; cacheReadInputTokens?: number; cacheCreationInputTokens?: number }

export async function runAgent(spec: RunSpec, deps: { query?: QueryFn; guard?: BudgetGuard; hostEnv?: Record<string, string | undefined> } = {}): Promise<RunResult> {
  const host = deps.hostEnv ?? process.env;
  deps.guard?.assertCanRun();
  const query = deps.query ?? (sdkQuery as unknown as QueryFn);
  const maxBudgetUsd = deps.guard ? Math.min(spec.maxBudgetUsd, deps.guard.remainingUsd) : spec.maxBudgetUsd;
  const abortController = new AbortController();
  let forced: ExitReason | undefined;
  const timer = spec.timeoutMs === undefined ? undefined : setTimeout(() => { forced = "timeout"; abortController.abort(); }, spec.timeoutMs);

  const options: Record<string, unknown> = {
    model: spec.model,
    maxTurns: spec.maxTurns,
    maxBudgetUsd,
    allowedTools: spec.tools,
    permissionMode: "dontAsk",
    cwd: spec.cwd,
    abortController,
    settingSources: [],
    env: spec.apiKey ? childEnv({ ANTHROPIC_API_KEY: spec.apiKey }, host) : childEnv(agentAuthEnv(host), host, { agentAuth: true }),
    systemPrompt: spec.systemPrompt ?? { type: "preset", preset: "claude_code", append: spec.contextPrefix ?? "" },
  };

  mkdirSync(dirname(spec.transcriptPath), { recursive: true });
  writeFileSync(spec.transcriptPath, "");
  const t0 = Date.now();
  let outTokens = 0;
  let res: Record<string, unknown> | undefined;
  try {
    for await (const m of query({ prompt: spec.prompt, options })) {
      appendFileSync(spec.transcriptPath, JSON.stringify(m) + "\n");
      const msg = m as { type?: string; message?: { usage?: { output_tokens?: number } } };
      if (msg.type === "assistant") {
        outTokens += msg.message?.usage?.output_tokens ?? 0;
        if (spec.maxTokens !== undefined && outTokens > spec.maxTokens) {
          forced = "max_tokens";
          abortController.abort();
          break;
        }
      }
      if (msg.type === "result") res = m as Record<string, unknown>;
    }
  } catch (e) {
    if (!forced) forced = "error";
    appendFileSync(spec.transcriptPath, JSON.stringify({ type: "foresight.error", message: String(e) }) + "\n");
  } finally {
    if (timer) clearTimeout(timer);
  }
  const wallMs = Date.now() - t0;

  const usage: Usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  for (const row of Object.values((res?.modelUsage ?? {}) as Record<string, ModelUsageRow>)) {
    usage.input += row.inputTokens ?? 0;
    usage.output += row.outputTokens ?? 0;
    usage.cacheRead += row.cacheReadInputTokens ?? 0;
    usage.cacheWrite += row.cacheCreationInputTokens ?? 0;
  }
  if (!res) usage.output = Math.max(usage.output, outTokens);
  const costUsd = typeof res?.total_cost_usd === "number" ? res.total_cost_usd : 0;
  const exitReason: ExitReason = forced ?? SUBTYPE[String(res?.subtype)] ?? "error";
  const turns = typeof res?.num_turns === "number" ? res.num_turns : 0;
  deps.guard?.record(costUsd);

  const out: RunResult = { transcriptPath: spec.transcriptPath, usage, costUsd, turns, wallMs, exitReason };
  if (spec.ledgerPath) {
    const transcriptSha256 = createHash("sha256").update(readFileSync(spec.transcriptPath)).digest("hex");
    const ev = appendEvent(spec.ledgerPath, {
      kind: "run",
      payload: { role: spec.role, model: spec.model, cwd: spec.cwd, cacheKey: spec.cacheKey ?? null, turns, wallMs, exitReason, usage, costUsd, maxBudgetUsd, transcriptSha256 },
    });
    out.ledgerId = ev.id;
  }
  return out;
}

export { OverBudgetError };
