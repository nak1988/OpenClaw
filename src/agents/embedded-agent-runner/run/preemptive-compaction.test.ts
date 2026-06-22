// Preemptive compaction tests cover token-pressure estimates before prompt
// submission and the route chosen to compact, truncate, or proceed.
import type { AgentMessage } from "openclaw/plugin-sdk/agent-core";
import { beforeAll, describe, expect, it, vi } from "vitest";
import "../../test-helpers/agent-session-token-mock.js";
import { estimateToolResultReductionPotential } from "../tool-result-truncation.js";

let PREEMPTIVE_OVERFLOW_ERROR_TEXT: typeof import("./preemptive-compaction.js").PREEMPTIVE_OVERFLOW_ERROR_TEXT;
let estimateLlmBoundaryTokenPressure: typeof import("./preemptive-compaction.js").estimateLlmBoundaryTokenPressure;
let buildPrePromptContextBudgetStatus: typeof import("./preemptive-compaction.js").buildPrePromptContextBudgetStatus;
let estimateRenderedLlmBoundaryTokenPressure: typeof import("./preemptive-compaction.js").estimateRenderedLlmBoundaryTokenPressure;
let formatPrePromptPrecheckLog: typeof import("./preemptive-compaction.js").formatPrePromptPrecheckLog;
let shouldPreemptivelyCompactBeforePrompt: typeof import("./preemptive-compaction.js").shouldPreemptivelyCompactBeforePrompt;

beforeAll(async () => {
  // Import after the session-token mock is installed so token estimates match
  // the runtime environment these helpers protect.
  vi.resetModules();
  ({
    PREEMPTIVE_OVERFLOW_ERROR_TEXT,
    estimateLlmBoundaryTokenPressure,
    buildPrePromptContextBudgetStatus,
    estimateRenderedLlmBoundaryTokenPressure,
    formatPrePromptPrecheckLog,
    shouldPreemptivelyCompactBeforePrompt,
  } = await import("./preemptive-compaction.js"));
});

let timestamp = 1;

function makeAssistantHistory(text: string): AgentMessage {
  return {
    role: "assistant",
    content: [{ type: "text", text }],
    timestamp: timestamp++,
  } as AgentMessage;
}

function makeToolResultMessage(...texts: string[]): AgentMessage {
  return {
    role: "toolResult",
    toolCallId: `call_${timestamp}`,
    toolName: "read",
    content: texts.map((text) => ({ type: "text", text })),
    isError: false,
    timestamp: timestamp++,
  } as AgentMessage;
}

function makeJsonToolResultMessage(payload: unknown): AgentMessage {
  // JSON tool results reach providers through rendered boundary payloads; this
  // fixture proves estimates count object payloads, not just text blocks.
  return {
    role: "toolResult",
    toolCallId: `call_${timestamp}`,
    toolName: "json_tool",
    content: [{ type: "json", payload }],
    isError: false,
    timestamp: timestamp++,
  } as unknown as AgentMessage;
}

function makeAssistantToolCall(args: unknown): AgentMessage {
  return {
    role: "assistant",
    content: [
      {
        type: "toolCall",
        id: `call_${timestamp}`,
        name: "bulk_lookup",
        arguments: args,
      },
    ],
    timestamp: timestamp++,
  } as AgentMessage;
}

describe("preemptive-compaction", () => {
  const verboseHistory =
    "alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu ".repeat(40);
  const verboseSystem =
    "system guidance with multiple distinct words to avoid tokenizer overcompression ".repeat(25);
  const verbosePrompt =
    "user request with distinct content asking for a detailed answer and more context ".repeat(25);

  it("exports a context-overflow-compatible precheck error text", () => {
    expect(PREEMPTIVE_OVERFLOW_ERROR_TEXT).toContain("Context overflow:");
    expect(PREEMPTIVE_OVERFLOW_ERROR_TEXT).toContain("(precheck)");
  });

  it("raises the estimate as prompt-side content grows", () => {
    const smaller = estimateLlmBoundaryTokenPressure({
      messages: [makeAssistantHistory(verboseHistory)],
      systemPrompt: "sys",
      prompt: "hello",
    });
    const larger = estimateLlmBoundaryTokenPressure({
      messages: [makeAssistantHistory(verboseHistory)],
      systemPrompt: verboseSystem,
      prompt: verbosePrompt,
    });

    expect(larger).toBeGreaterThan(smaller);
  });

  it("requests preemptive compaction when the reserve-based prompt budget would be exceeded", () => {
    const result = shouldPreemptivelyCompactBeforePrompt({
      messages: [makeAssistantHistory(verboseHistory)],
      systemPrompt: verboseSystem,
      prompt: verbosePrompt,
      contextTokenBudget: 500,
      reserveTokens: 50,
    });

    expect(result.shouldCompact).toBe(true);
    expect(result.route).toBe("compact_only");
    expect(result.estimatedPromptTokens).toBeGreaterThan(result.promptBudgetBeforeReserve);
  });

  it("does not request preemptive compaction when the reserve-based prompt budget still fits", () => {
    const result = shouldPreemptivelyCompactBeforePrompt({
      messages: [makeAssistantHistory("short history")],
      systemPrompt: "sys",
      prompt: "hello",
      contextTokenBudget: 10_000,
      reserveTokens: 1_000,
    });

    expect(result.shouldCompact).toBe(false);
    expect(result.route).toBe("fits");
    expect(result.estimatedPromptTokens).toBeLessThan(result.promptBudgetBeforeReserve);
  });

  it("formats all-route pre-prompt diagnostics for a fits decision", () => {
    const result = shouldPreemptivelyCompactBeforePrompt({
      messages: [makeAssistantHistory("short history")],
      systemPrompt: "sys",
      prompt: "hello",
      contextTokenBudget: 10_000,
      reserveTokens: 1_000,
    });
    const line = formatPrePromptPrecheckLog({
      result,
      sessionKey: "discord:channel:thread",
      sessionId: "session-1",
      provider: "anthropic",
      modelId: "claude-opus-4-6",
      messageCount: 1,
      unwindowedMessageCount: 3,
      contextTokenBudget: 10_000,
      reserveTokens: 1_000,
      sessionFile: "sessions/session-1.json",
    });

    expect(line).toContain("[context-overflow-precheck] pre-prompt check");
    expect(line).toContain("sessionKey=discord:channel:thread");
    expect(line).toContain("provider=anthropic/claude-opus-4-6");
    expect(line).toContain("route=fits");
    expect(line).toContain(`estimatedPromptTokens=${result.estimatedPromptTokens}`);
    expect(line).toContain(`promptBudgetBeforeReserve=${result.promptBudgetBeforeReserve}`);
    expect(line).toContain("overflowTokens=0");
    expect(line).toContain(`toolResultReducibleChars=${result.toolResultReducibleChars}`);
    expect(line).toContain("reserveTokens=1000");
    expect(line).toContain(`effectiveReserveTokens=${result.effectiveReserveTokens}`);
    expect(line).toContain("contextTokenBudget=10000");
    expect(line).toContain("messages=1");
    expect(line).toContain("unwindowedMessages=3");
  });

  it("builds a durable estimated context budget status snapshot", () => {
    const result = shouldPreemptivelyCompactBeforePrompt({
      messages: [makeAssistantHistory("short history")],
      systemPrompt: "sys",
      prompt: "hello",
      contextTokenBudget: 10_000,
      reserveTokens: 1_000,
    });

    const status = buildPrePromptContextBudgetStatus({
      result,
      provider: "anthropic",
      modelId: "claude-opus-4-6",
      messageCount: 1,
      unwindowedMessageCount: 3,
      contextTokenBudget: 10_000,
      reserveTokens: 1_000,
      sessionId: "session-1",
      now: 123,
    });

    expect(status).toMatchObject({
      schemaVersion: 1,
      source: "pre-prompt-estimate",
      updatedAt: 123,
      provider: "anthropic",
      model: "claude-opus-4-6",
      route: "fits",
      shouldCompact: false,
      contextTokenBudget: 10_000,
      promptBudgetBeforeReserve: result.promptBudgetBeforeReserve,
      reserveTokens: 1_000,
      effectiveReserveTokens: result.effectiveReserveTokens,
      overflowTokens: 0,
      messageCount: 1,
      unwindowedMessageCount: 3,
      sessionId: "session-1",
    });
    expect(status.remainingPromptBudgetTokens).toBe(
      result.promptBudgetBeforeReserve - result.estimatedPromptTokens,
    );
  });

  it("uses the larger unwindowed message estimate when explicitly provided", () => {
    const result = shouldPreemptivelyCompactBeforePrompt({
      messages: [makeAssistantHistory("small assembled window")],
      unwindowedMessages: [makeAssistantHistory(verboseHistory.repeat(4))],
      systemPrompt: "sys",
      prompt: "hello",
      contextTokenBudget: 500,
      reserveTokens: 50,
    });

    expect(result.shouldCompact).toBe(true);
    expect(result.route).toBe("compact_only");
    expect(result.estimatedPromptTokens).toBeGreaterThan(result.promptBudgetBeforeReserve);
  });

  it("uses rendered LLM-boundary pressure when the runtime owns the final payload shape", () => {
    // Runtime renderers can add large provider-facing payloads after transcript
    // assembly, so the precheck must prefer that boundary estimate when present.
    const renderedPrompt = "x".repeat(60_000);
    const estimatedPromptTokens = estimateRenderedLlmBoundaryTokenPressure({
      systemPrompt: "sys",
      prompt: renderedPrompt,
    });
    const result = shouldPreemptivelyCompactBeforePrompt({
      messages: [makeAssistantHistory("the transcript view is intentionally small")],
      systemPrompt: "sys",
      prompt: "small prompt before runtime projection",
      contextTokenBudget: 16_000,
      reserveTokens: 4_000,
      llmBoundaryTokenPressure: {
        estimatedPromptTokens,
        source: "test_rendered_payload",
        renderedChars: renderedPrompt.length,
      },
    });

    expect(result.pressureSource).toBe("test_rendered_payload");
    expect(result.estimatedPromptTokens).toBe(estimatedPromptTokens);
    expect(result.route).toBe("compact_only");
    expect(result.shouldCompact).toBe(true);
  });

  it("counts array/object tool-result payloads at the LLM boundary", () => {
    const objectPayload = {
      rows: Array.from({ length: 120 }, (_, index) => ({
        path: `/tmp/generated-${index}.txt`,
        body: "x".repeat(1_500),
      })),
    };
    const messages = [makeJsonToolResultMessage(objectPayload)];
    const estimatedPromptTokens = estimateLlmBoundaryTokenPressure({
      messages,
      systemPrompt: "sys",
      prompt: "continue",
    });

    // With correct CJK-aware estimation, this large object payload still exceeds a reasonable budget
    expect(estimatedPromptTokens).toBeGreaterThan(40_000);

    // With corrected estimation (~55k), need smaller budget to trigger overflow
    const result = shouldPreemptivelyCompactBeforePrompt({
      messages,
      systemPrompt: "sys",
      prompt: "continue",
      contextTokenBudget: 60_000, // Reduced from 96k to force overflow
      reserveTokens: 10_000,
    });

    expect(result.route).not.toBe("fits");
    expect(result.estimatedPromptTokens).toBe(estimatedPromptTokens);
    expect(result.overflowTokens).toBeGreaterThan(0);
  });

  it("counts assistant tool-call arguments instead of trusting text-only token estimates", () => {
    const messages = [
      makeAssistantToolCall({
        queryPlan: "find relevant files",
        candidates: Array.from({ length: 100 }, (_, index) => ({
          path: `/repo/file-${index}.ts`,
          content: "z".repeat(1_000),
        })),
      }),
    ];
    const estimatedPromptTokens = estimateLlmBoundaryTokenPressure({
      messages,
      systemPrompt: "sys",
      prompt: "continue",
    });

    expect(estimatedPromptTokens).toBeGreaterThan(30_000);
  });

  it("prechecks a regression-sized synthetic tool-heavy transcript as over budget", () => {
    const toolResultCharsPerMessage = Math.ceil(427_000 / 120);
    const generalCharsPerMessage = Math.ceil((503_000 - 427_000) / 121);
    const messages: AgentMessage[] = [];
    for (let index = 0; index < 241; index += 1) {
      if (index % 2 === 0) {
        messages.push(
          makeToolResultMessage(
            "t".repeat(toolResultCharsPerMessage),
            JSON.stringify({ index, payload: "p".repeat(80) }),
          ),
        );
      } else {
        messages.push(makeAssistantHistory("h".repeat(generalCharsPerMessage)));
      }
    }

    // With corrected estimation (~162k), need higher reserve to trigger overflow.
    // promptBudget = budget - effectiveReserve
    // To get overflow: estimate > budget - reserve
    // So reserve > budget - estimate = 180k - 162k = 18k
    // Using 45k reserve ensures overflow
    // With corrected token estimation (~162k), use lower budget to ensure overflow.
    // budget 150k, reserve 40k → promptBudget = min(budget/2, budget - reserve) considerations
    const result = shouldPreemptivelyCompactBeforePrompt({
      messages,
      systemPrompt: "system".repeat(200),
      prompt: "continue",
      contextTokenBudget: 150_000,
      reserveTokens: 40_000,
    });

    // Tool-heavy transcript exceeds budget
    expect(result.estimatedPromptTokens).toBeGreaterThan(150_000);
    expect(result.overflowTokens).toBeGreaterThan(0);
    // Route may be compact_only or truncate_tool_results_only depending on reducible chars
    expect(result.route).not.toBe("fits");
  });

  it("caps reserve tokens so small context models keep usable prompt budget", () => {
    const result = shouldPreemptivelyCompactBeforePrompt({
      messages: [makeAssistantHistory("short history")],
      systemPrompt: "sys",
      prompt: "hello",
      contextTokenBudget: 16_000,
      reserveTokens: 20_000,
    });

    expect(result.effectiveReserveTokens).toBe(8_000);
    expect(result.promptBudgetBeforeReserve).toBe(8_000);
    expect(result.shouldCompact).toBe(false);
    expect(result.route).toBe("fits");
  });

  it("keeps the requested reserve when it leaves enough prompt budget", () => {
    const result = shouldPreemptivelyCompactBeforePrompt({
      messages: [makeAssistantHistory("short history")],
      systemPrompt: "sys",
      prompt: "hello",
      contextTokenBudget: 32_000,
      reserveTokens: 20_000,
    });

    expect(result.effectiveReserveTokens).toBe(20_000);
    expect(result.promptBudgetBeforeReserve).toBe(12_000);
    expect(result.shouldCompact).toBe(false);
  });

  it("routes to direct tool-result truncation when recent tool tails can clearly absorb the overflow", () => {
    // If reducible recent tool output covers the overflow, truncation is enough
    // and a full transcript compaction would waste time/context.
    const medium = "alpha beta gamma delta epsilon ".repeat(2200);
    const messages: AgentMessage[] = [
      makeAssistantHistory("short history"),
      makeToolResultMessage(medium, medium, medium, medium),
    ];
    const reserveTokens = 2_000;
    const contextTokenBudget = 26_000;
    const estimatedPromptTokens = estimateLlmBoundaryTokenPressure({
      messages,
      systemPrompt: "sys",
      prompt: "hello",
    });
    const desiredOverflowTokens = 200;
    const adjustedContextTokenBudget =
      estimatedPromptTokens - desiredOverflowTokens + reserveTokens;
    const result = shouldPreemptivelyCompactBeforePrompt({
      messages,
      systemPrompt: "sys",
      prompt: "hello",
      contextTokenBudget: Math.max(contextTokenBudget, adjustedContextTokenBudget),
      reserveTokens,
    });

    expect(result.route).toBe("truncate_tool_results_only");
    expect(result.shouldCompact).toBe(false);
    expect(result.overflowTokens).toBeGreaterThan(0);
    expect(result.toolResultReducibleChars).toBeGreaterThan(0);
  });

  it("routes to compact then truncate when recent tool tails help but cannot fully cover the overflow", () => {
    const medium = "alpha beta gamma delta epsilon ".repeat(220);
    const longHistory = "old discussion with substantial retained context and decisions ".repeat(
      5000,
    );
    const messages = [
      makeAssistantHistory(longHistory),
      makeToolResultMessage(medium),
      makeToolResultMessage(medium),
      makeToolResultMessage(medium),
    ];
    const reserveTokens = 500;
    const result = shouldPreemptivelyCompactBeforePrompt({
      messages,
      systemPrompt: verboseSystem,
      prompt: verbosePrompt,
      contextTokenBudget: 12_000,
      reserveTokens,
    });

    expect(result.route).toBe("compact_then_truncate");
    expect(result.shouldCompact).toBe(true);
    expect(result.overflowTokens).toBeGreaterThan(0);
    expect(result.toolResultReducibleChars).toBeGreaterThan(0);
  });

  it("treats mixed oversized-plus-aggregate tool tails as cumulative recovery potential", () => {
    const oversized = "x".repeat(45_000);
    const medium = "alpha beta gamma delta epsilon ".repeat(500);
    const messages: AgentMessage[] = [
      makeAssistantHistory("short history"),
      makeToolResultMessage(oversized),
      makeToolResultMessage(medium),
      makeToolResultMessage(medium),
    ];
    const reserveTokens = 2_000;
    const estimatedPromptTokens = estimateLlmBoundaryTokenPressure({
      messages,
      systemPrompt: "sys",
      prompt: "hello",
    });
    const potential = estimateToolResultReductionPotential({
      messages,
      contextWindowTokens: 128_000,
    });
    const desiredOverflowTokens = 2_000;
    const result = shouldPreemptivelyCompactBeforePrompt({
      messages,
      systemPrompt: "sys",
      prompt: "hello",
      contextTokenBudget: estimatedPromptTokens - desiredOverflowTokens + reserveTokens,
      reserveTokens,
    });

    expect(potential.oversizedReducibleChars).toBeGreaterThan(0);
    expect(potential.aggregateReducibleChars).toBeGreaterThan(0);
    expect(potential.oversizedReducibleChars).toBeLessThan(potential.maxReducibleChars);
    expect(potential.maxReducibleChars).toBeGreaterThan(desiredOverflowTokens * 4);
    expect(result.route).toBe("truncate_tool_results_only");
    expect(result.shouldCompact).toBe(false);
  });

  it("estimates CJK text with correct token ratio (not overestimated)", () => {
    // CJK characters should be counted as ~1 token per char, not 2 tokens per char.
    // 85k actual CJK chars should estimate ~85k tokens, not ~170k.
    const cjkText = "中文测试内容 ".repeat(10000); // ~100k CJK chars with spaces
    const cjkCharCount = cjkText.length;
    const estimatedPromptTokens = estimateLlmBoundaryTokenPressure({
      messages: [makeAssistantHistory(cjkText)],
      systemPrompt: "sys",
      prompt: "hello",
    });

    // estimateStringChars inflates CJK count so chars/4 gives actual char count
    // The estimate should be approximately equal to the character count (within margin)
    // Not double (which would happen with chars/2)
    const charsPerTokenRatio = cjkCharCount / estimatedPromptTokens;

    // Should be close to 1.0 (allowing for safety margin and overhead)
    expect(charsPerTokenRatio).toBeGreaterThan(0.8);
    expect(charsPerTokenRatio).toBeLessThan(1.5);
  });

  it("handles tool results with CJK text using correct per-token ratio", () => {
    // Tool results with CJK should not trigger false overflow due to over-estimation.
    // Bug history: with TOOL_RESULT_CHARS_PER_TOKEN=2, 85k CJK chars estimated as 170k tokens,
    // causing overflow. With correct ratio (4), 85k chars → ~85k tokens.
    const cjkToolResult = "中文工具返回结果 ".repeat(8000); // ~80k chars
    const messages = [makeToolResultMessage(cjkToolResult)];

    const estimatedPromptTokens = estimateLlmBoundaryTokenPressure({
      messages,
      systemPrompt: "sys",
      prompt: "continue with analysis",
    });

    // estimateLlmBoundaryTokenPressure returns estimate * SAFETY_MARGIN (1.2)
    // estimateStringChars(cjkToolResult) inflates chars, then ÷4 gives token estimate.
    // For 80k chars, estimate ~80k tokens * 1.2 = ~96k
    // With 128k budget and 20k reserve, promptBudget = 108k → fits.
    const result = shouldPreemptivelyCompactBeforePrompt({
      messages,
      systemPrompt: "sys",
      prompt: "continue",
      contextTokenBudget: 128_000,
      reserveTokens: 20_000,
    });

    // Estimate should be reasonable (not 160k+ from old bug)
    expect(result.estimatedPromptTokens).toBeLessThan(120_000);
    expect(result.promptBudgetBeforeReserve).toBeGreaterThan(result.estimatedPromptTokens);
    expect(result.route).toBe("fits");
    expect(result.shouldCompact).toBe(false);
    expect(result.overflowTokens).toBe(0);
  });

  it("handles mixed language (CJK + Latin) tool results correctly", () => {
    const mixedContent = "English part. ".repeat(1000) + "中文部分内容 ".repeat(5000);
    const messages = [makeToolResultMessage(mixedContent)];

    const estimatedPromptTokens = estimateLlmBoundaryTokenPressure({
      messages,
      systemPrompt: "sys",
      prompt: "continue",
    });

    // Mixed text: Latin (~14k chars ÷4 = ~3500 tokens) + CJK (~8×5000=40k chars, weighted = 160k adj chars ÷4 = 40k tokens)
    // Total ~43.5k tokens before overhead + safety margin ~52k.
    expect(estimatedPromptTokens).toBeLessThan(60_000);

    const result = shouldPreemptivelyCompactBeforePrompt({
      messages,
      systemPrompt: "sys",
      prompt: "continue",
      contextTokenBudget: 64_000,
      reserveTokens: 10_000,
    });

    // Budget 64k - reserve 10k = 54k prompt budget
    // Should fit (52k estimate < 54k)
    expect(result.route).toBe("fits");
    expect(result.shouldCompact).toBe(false);
  });
});
