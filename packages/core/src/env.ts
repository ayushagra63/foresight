// Explicit environments for every child process Foresight starts (D2).
// Host variables are dropped unless allow-listed here, so the Bedrock and AWS
// setup of the developer's Claude Code (and any tokens) never leak into a
// world, a sandboxed command, or an agent run.

const ALLOW = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "LC_ALL", "LC_CTYPE", "TERM", "TMPDIR", "TZ"] as const;
const FORBIDDEN = /^(CLAUDE_CODE_USE_BEDROCK|CLAUDE_CODE_USE_VERTEX|AWS_.*|ANTHROPIC_BEDROCK_.*)$/;

export function childEnv(
  extra: Record<string, string>,
  host: Record<string, string | undefined> = process.env,
  opts: { agentAuth?: boolean } = {},
): Record<string, string> {
  if (!opts.agentAuth) {
    for (const k of Object.keys(extra)) {
      if (FORBIDDEN.test(k)) throw new Error(`childEnv: ${k} would route model calls through Bedrock or AWS (D2); only agent runs may inherit sign-in (D19)`);
    }
  }
  const env: Record<string, string> = {};
  for (const k of ALLOW) {
    const v = host[k];
    if (v !== undefined) env[k] = v;
  }
  const quiet: Record<string, string> = opts.agentAuth ? { DISABLE_TELEMETRY: "1", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" } : {};
  return { ...env, ...extra, ...quiet };
}

// D19: an agent run signs in the way the host's Claude Code does (subscription login under HOME, an API key,
// or a cloud provider), so users pay through their own agent. Only sign-in and model-mapping variables
// pass; telemetry, OpenTelemetry exporters, session ids and unrelated tokens never do, and telemetry is
// switched off in the child. Worlds and sandboxed commands never get any of this (childEnv without agentAuth).
const AUTH = /^(CLAUDE_CODE_USE_BEDROCK|CLAUDE_CODE_USE_VERTEX|CLAUDE_CODE_SKIP_(BEDROCK|VERTEX)_AUTH|AWS_(PROFILE|REGION|DEFAULT_REGION|ACCESS_KEY_ID|SECRET_ACCESS_KEY|SESSION_TOKEN|BEARER_TOKEN_BEDROCK|CONFIG_FILE|SHARED_CREDENTIALS_FILE)|ANTHROPIC_(API_KEY|AUTH_TOKEN|BASE_URL|BEDROCK_BASE_URL|VERTEX_BASE_URL|VERTEX_PROJECT_ID|MODEL|SMALL_FAST_MODEL|DEFAULT_(OPUS|SONNET|HAIKU)_MODEL)|CLOUD_ML_REGION|VERTEX_REGION_[A-Z0-9_]+|GOOGLE_APPLICATION_CREDENTIALS)$/;

export function agentAuthEnv(host: Record<string, string | undefined> = process.env): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(host)) if (v !== undefined && AUTH.test(k)) out[k] = v;
  return out;
}
