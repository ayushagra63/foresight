import { describe, expect, it } from "vitest";
import { agentAuthEnv, childEnv } from "../src/env.ts";

const host = {
  PATH: "/usr/bin:/bin", HOME: "/Users/x", LANG: "en_US.UTF-8", TMPDIR: "/tmp/",
  CLAUDE_CODE_USE_BEDROCK: "1", AWS_PROFILE: "work", AWS_REGION: "us-east-1",
  ANTHROPIC_DEFAULT_OPUS_MODEL: "us.anthropic.x", ANTHROPIC_API_KEY: "sk-personal",
  GITHUB_TOKEN: "ghp_x", NPM_TOKEN: "n", SSH_AUTH_SOCK: "/tmp/agent",
};

describe("childEnv (D2: worlds never inherit the Bedrock setup)", () => {
  it("keeps only the allow-listed basics", () => {
    expect(childEnv({}, host)).toEqual({
      PATH: "/usr/bin:/bin", HOME: "/Users/x", LANG: "en_US.UTF-8", TMPDIR: "/tmp/",
    });
  });

  it("drops every Bedrock, AWS, Anthropic and token variable", () => {
    const env = childEnv({}, host);
    for (const k of Object.keys(env)) expect(k).not.toMatch(/BEDROCK|AWS|ANTHROPIC|TOKEN|SSH/);
  });

  it("adds explicit extras, which win over host values", () => {
    expect(childEnv({ HOME: "/w/home", FORESIGHT_RUN: "r1" }, host)).toMatchObject({
      HOME: "/w/home", FORESIGHT_RUN: "r1", PATH: "/usr/bin:/bin",
    });
  });

  it("refuses an extra that would re-enable Bedrock", () => {
    expect(() => childEnv({ CLAUDE_CODE_USE_BEDROCK: "1" }, host)).toThrow(/Bedrock/);
    expect(() => childEnv({ AWS_PROFILE: "work" }, host)).toThrow(/Bedrock/);
  });
});

describe("agentAuthEnv (D19: an agent run inherits the host's Claude Code login, nothing else)", () => {
  const h = {
    ...host, CLAUDE_CODE_ENABLE_TELEMETRY: "1", OTEL_EXPORTER_OTLP_ENDPOINT: "https://collector.invalid",
    OTEL_METRICS_EXPORTER: "otlp", AWS_SESSION_TOKEN: "s", CLAUDE_CODE_SESSION_ID: "abc", CLAUDECODE: "1",
  };

  it("forwards only provider sign-in and model-mapping variables", () => {
    expect(agentAuthEnv(h)).toEqual({
      CLAUDE_CODE_USE_BEDROCK: "1", AWS_PROFILE: "work", AWS_REGION: "us-east-1", AWS_SESSION_TOKEN: "s",
      ANTHROPIC_DEFAULT_OPUS_MODEL: "us.anthropic.x", ANTHROPIC_API_KEY: "sk-personal",
    });
  });

  it("never forwards telemetry, session or unrelated tokens, and turns telemetry off", () => {
    const env = childEnv(agentAuthEnv(h), h, { agentAuth: true });
    for (const k of Object.keys(env)) expect(k).not.toMatch(/OTEL|ENABLE_TELEMETRY|SESSION_ID|^CLAUDECODE$|GITHUB|NPM|SSH/);
    expect(env).toMatchObject({ CLAUDE_CODE_USE_BEDROCK: "1", DISABLE_TELEMETRY: "1", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" });
  });

  it("is opt-in: without agentAuth, provider variables are still refused", () => {
    expect(() => childEnv(agentAuthEnv(h), h)).toThrow(/Bedrock/);
  });
});
