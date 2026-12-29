// Single-shot model calls for the forecaster and judge, plus cassette mode (brief 10: record and replay,
// so tests and re-runs need no model calls). A cassette never falls through to a live call by itself.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { runAgent, type BudgetGuard } from "@foresight/runner";

export interface ModelRequest { system: string; prompt: string }
export interface ModelResponse { text: string; costUsd: number }
export interface ForecastModel { complete(req: ModelRequest): Promise<ModelResponse> }

export class CassetteMissError extends Error {
  readonly key: string;
  constructor(key: string, dir: string) {
    super(`cassette miss ${key} in ${dir}: record it with a live model (FORESIGHT_LIVE=1, D19)`);
    this.key = key;
    this.name = "CassetteMissError";
  }
}

export function requestKey(req: ModelRequest): string {
  return createHash("sha256").update(JSON.stringify({ system: req.system, prompt: req.prompt })).digest("hex");
}

/** Replays recorded responses from `dir`; on a miss, records from `inner` if given, else throws. */
export function cassetteModel(dir: string, inner?: ForecastModel): ForecastModel {
  return {
    async complete(req) {
      const key = requestKey(req);
      const file = join(dir, `${key}.json`);
      if (existsSync(file)) return (JSON.parse(readFileSync(file, "utf8")) as { response: ModelResponse }).response;
      if (!inner) throw new CassetteMissError(key, dir);
      const response = await inner.complete(req);
      mkdirSync(dir, { recursive: true });
      writeFileSync(file, JSON.stringify({ key, request: req, response }, null, 1) + "\n");
      return response;
    },
  };
}

/** Where Foresight keeps state: FORESIGHT_HOME, else the plugin's data dir (D17), else ~/.foresight. */
export function foresightHome(env: Record<string, string | undefined> = process.env): string {
  return env.FORESIGHT_HOME ?? env.CLAUDE_PLUGIN_DATA ?? join(homedir(), ".foresight");
}

// Aliases, so the host's provider maps them to its own model ids (D19); no provider-specific id lives in code.
export const DEFAULT_MODELS = { forecaster: "opus", judge: "sonnet" } as const;

export interface AgentModelOptions {
  /** Omit to sign in the way the host's Claude Code does (D19). */
  apiKey?: string;
  role: "forecaster" | "judge" | string;
  model?: string;
  maxBudgetUsd: number;
  ledgerPath?: string;
  runsDir?: string;
  guard?: BudgetGuard;
  timeoutMs?: number;
}

/** A live single-shot call through the runner (Agent SDK, no tools, empty cwd, explicit env, telemetry off). */
export function agentModel(o: AgentModelOptions): ForecastModel {
  const model = o.model ?? (DEFAULT_MODELS as Record<string, string>)[o.role] ?? DEFAULT_MODELS.forecaster;
  return {
    async complete(req) {
      const cwd = mkdtempSync(join(tmpdir(), `fs-${o.role}-`));
      const key = requestKey(req);
      const transcriptPath = join(o.runsDir ?? join(foresightHome(), "runs"), `${o.role}-${key.slice(0, 16)}-${Date.now()}.jsonl`);
      const r = await runAgent(
        {
          cwd, role: o.role, model, prompt: req.prompt, systemPrompt: req.system, tools: [], maxTurns: 1,
          maxBudgetUsd: o.maxBudgetUsd, transcriptPath, cacheKey: key,
          ...(o.apiKey ? { apiKey: o.apiKey } : {}),
          ...(o.ledgerPath ? { ledgerPath: o.ledgerPath } : {}),
          ...(o.timeoutMs ? { timeoutMs: o.timeoutMs } : {}),
        },
        o.guard ? { guard: o.guard } : {},
      );
      if (r.exitReason !== "success") throw new Error(`${o.role} run ended with ${r.exitReason} (transcript ${transcriptPath})`);
      let text = "";
      for (const line of readFileSync(transcriptPath, "utf8").split("\n")) {
        if (!line) continue;
        const m = JSON.parse(line) as { type?: string; result?: unknown };
        if (m.type === "result" && typeof m.result === "string") text = m.result;
      }
      return { text, costUsd: r.costUsd };
    },
  };
}

/** The first JSON object or array in a model answer (fenced or bare), or undefined. */
export function extractJSON(text: string): unknown {
  const fenced = /```(?:json)?\s*\n([\s\S]*?)\n```/.exec(text);
  const candidates = fenced ? [fenced[1]!] : [];
  const start = text.search(/[[{]/);
  if (start >= 0) {
    const open = text[start]!, close = open === "{" ? "}" : "]";
    const end = text.lastIndexOf(close);
    if (end > start) candidates.push(text.slice(start, end + 1));
  }
  for (const c of candidates) {
    try {
      return JSON.parse(c);
    } catch {
      /* try the next */
    }
  }
  return undefined;
}
