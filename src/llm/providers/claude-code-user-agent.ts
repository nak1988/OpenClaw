// Single source of truth for the Claude Code CLI version advertised on the
// OAuth (`claude-cli/*`) user-agent.
//
// When OpenClaw authenticates to Anthropic with an OAuth bearer token
// (`sk-ant-oat...`), it must look like the real Claude Code CLI. Anthropic
// validates the `claude-cli/<version>` user-agent against a recency window, so
// a stale hardcoded version makes OAuth bearer auth fail with
// `authentication_error: Invalid bearer token` even though the token is valid
// (see https://github.com/openclaw/openclaw/issues/94716).
//
// The version was previously hardcoded as `2.1.75` in two separate places that
// drifted independently. This module collapses them into one value and adds a
// release-independent override so a future Anthropic bump can be matched by
// operators without shipping a new build.
//
// Resolution order:
//   1. `OPENCLAW_CLAUDE_CODE_VERSION` env override (must be a bare semver such
//      as `2.1.200`).
//   2. `DEFAULT_CLAUDE_CODE_VERSION` below.
//
// We deliberately do NOT shell out to `claude --version`: this runs on the hot
// auth path, the standalone CLI is frequently not installed alongside OpenClaw,
// and spawning a subprocess on the auth-provider boundary is needless risk.

/**
 * Default Claude Code CLI version reported in the OAuth user-agent. Bump this
 * (or set `OPENCLAW_CLAUDE_CODE_VERSION`) whenever Anthropic tightens the
 * accepted `claude-cli/*` recency window.
 */
export const DEFAULT_CLAUDE_CODE_VERSION = "2.1.177";

/** Env var that overrides the reported Claude Code CLI version at runtime. */
export const CLAUDE_CODE_VERSION_ENV = "OPENCLAW_CLAUDE_CODE_VERSION";

const BARE_SEMVER = /^\d+\.\d+\.\d+$/;

/**
 * Resolve the Claude Code CLI version to advertise. Falls back to
 * {@link DEFAULT_CLAUDE_CODE_VERSION} when the override is unset or malformed.
 */
export function resolveClaudeCodeVersion(env: NodeJS.ProcessEnv = process.env): string {
  const override = env[CLAUDE_CODE_VERSION_ENV]?.trim();
  if (override && BARE_SEMVER.test(override)) {
    return override;
  }
  return DEFAULT_CLAUDE_CODE_VERSION;
}

/** Build the `claude-cli/<version>` user-agent for the OAuth bearer auth path. */
export function buildClaudeCliUserAgent(env: NodeJS.ProcessEnv = process.env): string {
  return `claude-cli/${resolveClaudeCodeVersion(env)}`;
}
