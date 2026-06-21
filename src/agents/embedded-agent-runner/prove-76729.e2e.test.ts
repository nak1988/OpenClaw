// Real behavior proof for #76729: assistant reply preservation after compaction rotation.
// Run: node scripts/run-vitest.mjs src/agents/embedded-agent-runner/prove-76729.e2e.test.ts
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Message } from "openclaw/plugin-sdk/llm";
import { SessionManager } from "openclaw/plugin-sdk/agent-sessions";
import { describe, expect, it } from "vitest";
import { makeAgentAssistantMessage } from "../test-helpers/agent-message-fixtures.js";
import {
  rotateTranscriptAfterCompaction,
} from "./compaction-successor-transcript.js";

function isMessageWithContent(value: unknown): value is Message {
  return (
    typeof value === "object" &&
    value !== null &&
    "role" in value &&
    (value as { role: unknown }).role !== "bashExecution"
  );
}

function makeAssistant(text: string, timestamp: number) {
  return makeAgentAssistantMessage({
    content: [{ type: "text", text }],
    timestamp,
  });
}

function getMessageText(msg: Message): string {
  if (typeof msg.content === "string") {
    return msg.content;
  }
  if (Array.isArray(msg.content)) {
    return msg.content
      .map((b) => (b.type === "text" ? b.text : ""))
      .join(" ");
  }
  return "";
}

describe("prove-76729 — real behavior proof", () => {
  it("preserves assistant reply before compaction boundary", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "prove-76729-"));
    const manager = SessionManager.create(tmpDir, tmpDir);

    manager.appendMessage({ role: "user", content: "What's the weather today?", timestamp: 1_000 });
    manager.appendMessage(makeAssistant("It's sunny and 72 degrees in San Francisco.", 2_000));
    const firstKeptId = manager.appendMessage(
      { role: "user", content: "What about tomorrow?", timestamp: 3_000 },
    );
    manager.appendMessage(makeAssistant("Tomorrow will be cloudy with a chance of rain.", 4_000));
    manager.appendCompaction(
      "User asked about weather, assistant provided today's forecast.",
      firstKeptId,
      5_000,
    );
    manager.appendMessage(
      { role: "user", content: "Should I bring an umbrella?", timestamp: 5_000 },
    );

    const sessionFile = manager.getSessionFile()!;
    const result = await rotateTranscriptAfterCompaction({
      sessionManager: manager,
      sessionFile,
      now: () => new Date("2026-06-19T12:00:00.000Z"),
    });

    expect(result.rotated).toBe(true);
    const successor = SessionManager.open(result.sessionFile!);

    const proof: string[] = [];
    proof.push("");
    proof.push("=== Real behavior proof for #76729 ===");
    proof.push("");

    proof.push("Session branch entries:");
    for (const entry of manager.getBranch()) {
      if (entry.type === "message") {
        if (isMessageWithContent(entry.message)) {
          const msg = entry.message;
          const txt = getMessageText(msg);
          proof.push(`  [${msg.role}] "${txt}"`);
        } else {
          proof.push(`  [${entry.message.role}] (no text content)`);
        }
      } else if (entry.type === "compaction") {
        proof.push(`  compaction(firstKept=${entry.firstKeptEntryId.slice(0, 8)}): ${entry.summary}`);
      } else {
        proof.push(`  ${entry.type}`);
      }
    }

    proof.push("");
    proof.push("Successor transcript buildSessionContext().messages:");
    for (const msg of successor.buildSessionContext().messages) {
      if (msg.role === "compactionSummary") {
        proof.push(`  [compactionSummary] summary="${msg.summary}"`);
      } else if (isMessageWithContent(msg)) {
        proof.push(`  [${msg.role}] "${getMessageText(msg)}"`);
      } else {
        proof.push(`  [${msg.role}] (no text content)`);
      }
    }

    proof.push("");
    proof.push("Context messages JSON:");
    const json = successor.buildSessionContext().messages.map((m) => {
      if (m.role === "compactionSummary") {
        return { role: "compactionSummary", summary: m.summary, tokensBefore: m.tokensBefore };
      }
      if (isMessageWithContent(m)) {
        return { role: m.role, content: m.content, timestamp: m.timestamp };
      }
      return { role: m.role };
    });
    proof.push(JSON.stringify(json, null, 2));

    const ctx = successor.buildSessionContext().messages;
    const hasAssistantPreserved = ctx.some(
      (m) => m.role === "assistant" && isMessageWithContent(m) &&
        getMessageText(m).includes("sunny"),
    );
    const hasUserSurviving = ctx.some(
      (m) => m.role === "user" && isMessageWithContent(m) &&
        typeof m.content === "string" &&
        m.content.includes("tomorrow"),
    );
    const summarizedRemoved = !ctx.some(
      (m) => m.role === "user" && isMessageWithContent(m) &&
        typeof m.content === "string" &&
        m.content.includes("weather today"),
    );

    proof.push("");
    proof.push(`hasAssistantPreserved (sunny): ${hasAssistantPreserved}`);
    proof.push(`hasUserSurviving (tomorrow): ${hasUserSurviving}`);
    proof.push(`summarizedRemoved (weather today): ${summarizedRemoved}`);
    proof.push("");

    const proofFile = path.join(os.tmpdir(), "prove-76729-output.txt");
    fs.writeFileSync(proofFile, proof.join("\n"));

    expect(hasAssistantPreserved).toBe(true);
    expect(hasUserSurviving).toBe(true);
    expect(summarizedRemoved).toBe(true);

    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 3 });
  });
});
