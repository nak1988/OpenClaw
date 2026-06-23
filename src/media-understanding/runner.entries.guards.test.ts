// Runner entry guard tests cover malformed decision data formatting without
// depending on provider execution.
import { describe, expect, it } from "vitest";
import { formatDecisionSummary, formatMissingProviderHint } from "./runner.entries.js";
import type { MediaUnderstandingDecision } from "./types.js";

describe("media-understanding formatDecisionSummary guards", () => {
  it("formats skipped summary when decision.attachments is undefined", () => {
    expect(
      formatDecisionSummary({
        capability: "image",
        outcome: "skipped",
        attachments: undefined as unknown as MediaUnderstandingDecision["attachments"],
      }),
    ).toBe("image: skipped");
  });

  it("counts malformed attachment attempts as unchosen", () => {
    expect(
      formatDecisionSummary({
        capability: "video",
        outcome: "skipped",
        attachments: [{ attachmentIndex: 0, attempts: { bad: true } }],
      } as unknown as MediaUnderstandingDecision),
    ).toBe("video: skipped (0/1)");
  });

  it("ignores non-string provider/model/reason fields", () => {
    expect(
      formatDecisionSummary({
        capability: "audio",
        outcome: "failed",
        attachments: [
          {
            attachmentIndex: 0,
            chosen: {
              outcome: "failed",
              provider: { bad: true },
              model: 42,
            },
            attempts: [{ reason: { malformed: true } }],
          },
        ],
      } as unknown as MediaUnderstandingDecision),
    ).toBe("audio: failed (0/1)");
  });
});

describe("media-understanding formatMissingProviderHint", () => {
  it("returns the catalog hint for a known externalized provider (amazon-bedrock)", () => {
    const hint = formatMissingProviderHint("amazon-bedrock");
    expect(hint).toContain("openclaw plugins install @openclaw/amazon-bedrock-provider");
    expect(hint).toContain("openclaw plugins registry --refresh");
    expect(hint).toContain("openclaw doctor --fix");
    expect(hint).toContain("official external plugin");
  });

  it("falls back to the conventional package hint for an externalized provider not yet in catalog (mystery-provider)", () => {
    const hint = formatMissingProviderHint("mystery-provider");
    expect(hint).toContain("openclaw plugins install @openclaw/mystery-provider-provider");
    expect(hint).toContain("openclaw plugins registry --refresh");
    expect(hint).toContain("openclaw doctor --fix");
    // Tier 2 wording is "external plugin", not "official external plugin".
    expect(hint).not.toContain("official external plugin");
  });

  it("returns empty string for an empty/whitespace id", () => {
    expect(formatMissingProviderHint("")).toBe("");
    expect(formatMissingProviderHint("   ")).toBe("");
  });

  it("returns empty string for an id that does not look like a plugin id", () => {
    expect(formatMissingProviderHint("bad/id")).toBe("");
    expect(formatMissingProviderHint("a")).toBe("");
    // Multi-segment path with slash is not a plugin id.
    expect(formatMissingProviderHint("some/long/path")).toBe("");
  });

  it("produces a hint suffix that, when appended to the legacy message, preserves the legacy prefix (catalog-known id)", () => {
    const providerId = "amazon-bedrock";
    const legacyPrefix = `Media provider not available: ${providerId}`;
    const hint = formatMissingProviderHint(providerId);
    const composed = `${legacyPrefix}${hint}`;
    expect(composed).toMatch(
      /^Media provider not available: amazon-bedrock .*openclaw plugins install/,
    );
    // Tier 1 includes the "official" prefix in the wording.
    expect(composed).toMatch(/official external plugin/);
  });

  it("produces a hint suffix that, when appended to the legacy message, preserves the legacy prefix (tier 2 fallback)", () => {
    const providerId = "mystery-provider";
    const legacyPrefix = `Media provider not available: ${providerId}`;
    const hint = formatMissingProviderHint(providerId);
    const composed = `${legacyPrefix}${hint}`;
    expect(composed).toMatch(
      /^Media provider not available: mystery-provider .*openclaw plugins install/,
    );
    // Tier 2 does not include "official" prefix.
    expect(composed).not.toMatch(/official external plugin/);
  });
});
