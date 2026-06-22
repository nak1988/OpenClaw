// Covers the Claude Code OAuth user-agent version resolver.
import { describe, expect, it } from "vitest";
import {
  buildClaudeCliUserAgent,
  CLAUDE_CODE_VERSION_ENV,
  DEFAULT_CLAUDE_CODE_VERSION,
  resolveClaudeCodeVersion,
} from "./claude-code-user-agent.js";

describe("resolveClaudeCodeVersion", () => {
  it("uses the bundled default when no override is set", () => {
    expect(resolveClaudeCodeVersion({})).toBe(DEFAULT_CLAUDE_CODE_VERSION);
  });

  it("no longer reports the stale 2.1.75 version that broke OAuth bearer auth", () => {
    expect(resolveClaudeCodeVersion({})).not.toBe("2.1.75");
    expect(buildClaudeCliUserAgent({})).not.toContain("2.1.75");
  });

  it("honors a well-formed env override", () => {
    expect(resolveClaudeCodeVersion({ [CLAUDE_CODE_VERSION_ENV]: "2.1.200" })).toBe("2.1.200");
    expect(buildClaudeCliUserAgent({ [CLAUDE_CODE_VERSION_ENV]: "2.1.200" })).toBe(
      "claude-cli/2.1.200",
    );
  });

  it("trims surrounding whitespace from the override", () => {
    expect(resolveClaudeCodeVersion({ [CLAUDE_CODE_VERSION_ENV]: "  2.1.190  " })).toBe("2.1.190");
  });

  it("falls back to the default for malformed overrides", () => {
    for (const bad of ["", "latest", "2.1", "v2.1.0", "2.1.0-beta"]) {
      expect(resolveClaudeCodeVersion({ [CLAUDE_CODE_VERSION_ENV]: bad })).toBe(
        DEFAULT_CLAUDE_CODE_VERSION,
      );
    }
  });

  it("builds a claude-cli user-agent from the default", () => {
    expect(buildClaudeCliUserAgent({})).toBe(`claude-cli/${DEFAULT_CLAUDE_CODE_VERSION}`);
  });
});
