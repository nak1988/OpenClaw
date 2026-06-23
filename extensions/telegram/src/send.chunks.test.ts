import { describe, expect, it } from "vitest";
import { splitTelegramRichMarkdownChunks } from "./rich-message.js";
import { splitTelegramPlainTextChunksForTests } from "./send.js";

describe("splitTelegramRichMarkdownChunks", () => {
  it("hard-splits a chunk that exceeds the limit when markdown-aware split fails", () => {
    // A long fenced code block with no safe break points inside the fence.
    // The markdown-aware chunker may return a single chunk that is still over
    // the limit because it cannot split inside the code block.
    const codeBlock = "```\n" + "A".repeat(500) + "\n```";
    const chunks = splitTelegramRichMarkdownChunks(codeBlock, 200, "length");
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(200);
    }
    // Chunks may not round-trip exactly due to fence reopen/close markers
    // and whitespace trimming at break points; verify total length is preserved
    // within reasonable tolerance (fence markers add overhead).
    const totalChunkLength = chunks.reduce((sum, c) => sum + c.length, 0);
    expect(totalChunkLength).toBeGreaterThanOrEqual(codeBlock.length);
  });

  it("splits a long structured markdown response into bounded chunks", () => {
    const markdown = [
      "# Summary",
      "This is a long paragraph with many words that should be split correctly. " +
        "word ".repeat(200),
      "## Details",
      "- bullet one",
      "- bullet two",
      "- " + "A".repeat(300),
      "```python\n" + "B".repeat(500) + "\n```",
      "## Conclusion",
      "Final paragraph here.",
    ].join("\n\n");
    const chunks = splitTelegramRichMarkdownChunks(markdown, 400, "length");
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(400);
    }
    // Verify no silent data loss: total chunk length should be at least the
    // original text length (fence markers may add overhead, but never drop text).
    const totalChunkLength = chunks.reduce((sum, c) => sum + c.length, 0);
    expect(totalChunkLength).toBeGreaterThanOrEqual(markdown.length);
  });

  it("preserves short messages without unnecessary splitting", () => {
    const short = "Hello world";
    const chunks = splitTelegramRichMarkdownChunks(short, 400, "length");
    expect(chunks).toEqual([short]);
  });
});
