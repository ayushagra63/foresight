// Explicit environments for every child process Foresight starts (D2).
// Host variables are dropped unless allow-listed here, so the Bedrock and AWS
// setup of the developer's Claude Code (and any tokens) never leak into a
// world, a sandboxed command, or an agent run.

const ALLOW = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "LC_ALL", "LC_CTYPE", "TERM", "TMPDIR", "TZ"] as const;
const FORBIDDEN = /^(CLAUDE_CODE_USE_BEDROCK|CLAUDE_CODE_USE_VERTEX|AWS_.*|ANTHROPIC_BEDROCK_.*)$/;

export function childEnv(
  extra: Record<string, string>,
  host: Record<string, string | undefined> = process.env,
): Record<string, string> {
  for (const k of Object.keys(extra)) {
    if (FORBIDDEN.test(k)) throw new Error(`childEnv: ${k} would route model calls through Bedrock or AWS (D2)`);
  }
  const env: Record<string, string> = {};
  for (const k of ALLOW) {
    const v = host[k];
    if (v !== undefined) env[k] = v;
  }
  return { ...env, ...extra };
}
