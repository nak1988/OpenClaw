// Live-proof harness for issue #94716 (stale claude-cli OAuth user-agent).
//
// Drives the patched Anthropic provider (src/llm/providers/anthropic.ts) through
// its real OAuth bearer-auth path by calling streamAnthropic() with an OAuth
// token (`sk-ant-oat...`). globalThis.fetch is stubbed only to CAPTURE the
// outgoing request headers the Anthropic SDK actually sends — no network call is
// made. We print the real `user-agent` header so the previously hardcoded
// `claude-cli/2.1.75` is observably gone and the env override is observably live.
//
// Run: pnpm exec tsx scripts/proof-anthropic-oauth-user-agent.mts
//
// All identifiers are synthetic; the OAuth token is fake.

import { streamAnthropic } from "../src/llm/providers/anthropic.js";
import {
  CLAUDE_CODE_VERSION_ENV,
  DEFAULT_CLAUDE_CODE_VERSION,
} from "../src/llm/providers/claude-code-user-agent.js";
import type { Context, Model } from "../src/llm/types.js";

const model = {
  id: "claude-sonnet-4-6",
  name: "Claude Sonnet 4.6",
  provider: "anthropic",
  api: "anthropic-messages",
  baseUrl: "https://api.anthropic.com",
  reasoning: true,
  input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 200_000,
  maxTokens: 4096,
} satisfies Model<"anthropic-messages">;

const context = {
  messages: [{ role: "user", content: "hello", timestamp: 1 }],
} satisfies Context;

async function captureUserAgent(): Promise<string | null> {
  const realFetch = globalThis.fetch;
  let captured: string | null = null;
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const headers = new Headers(init?.headers as HeadersInit | undefined);
    captured = headers.get("user-agent");
    // Short-circuit before any real network I/O.
    throw new Error("proof-stop: header captured");
  }) as typeof fetch;
  try {
    const stream = streamAnthropic(model, context, { apiKey: "sk-ant-oat01-fake-proof-token" });
    await stream.result().catch(() => undefined);
  } finally {
    globalThis.fetch = realFetch;
  }
  return captured;
}

async function main(): Promise<void> {
  delete process.env[CLAUDE_CODE_VERSION_ENV];
  const defaultUa = await captureUserAgent();
  console.log(`default user-agent (OAuth path):          ${defaultUa}`);
  console.log(
    `expected default:                         claude-cli/${DEFAULT_CLAUDE_CODE_VERSION}`,
  );
  console.log(
    `still sends stale claude-cli/2.1.75?       ${String(defaultUa?.includes("2.1.75"))}`,
  );

  process.env[CLAUDE_CODE_VERSION_ENV] = "2.1.250";
  const overriddenUa = await captureUserAgent();
  console.log(`\n${CLAUDE_CODE_VERSION_ENV}=2.1.250 user-agent:  ${overriddenUa}`);
  delete process.env[CLAUDE_CODE_VERSION_ENV];

  const ok =
    defaultUa === `claude-cli/${DEFAULT_CLAUDE_CODE_VERSION}` &&
    !defaultUa.includes("2.1.75") &&
    overriddenUa === "claude-cli/2.1.250";
  console.log(`\nPROOF ${ok ? "PASS" : "FAIL"}`);
  if (!ok) {
    process.exitCode = 1;
  }
}

await main();
