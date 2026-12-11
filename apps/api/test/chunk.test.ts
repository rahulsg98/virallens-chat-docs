import { describe, expect, it } from "vitest";
import { chunkDocument } from "../src/ingest/chunk";
import { verifyTranscription } from "../src/ingest/verify";
import { assertEmbeddings } from "../src/ai/gemini";

const table = (rows: number) =>
  ["| Tier | Days |", "| --- | --- |", ...Array.from({ length: rows }, (_, i) => `| Tier ${i} with a fairly long description | ${i} |`)].join("\n");

describe("chunkDocument", () => {
  it("keeps a table whole and records its section and page", () => {
    const chunks = chunkDocument([
      { page: 1, markdown: "# Policy\n\n## 2. Annual leave\n\nLeave depends on tenure.\n\n" + table(3) },
      { page: 2, markdown: "## 3. Sick leave\n\nTwelve days." },
    ]);
    const withTable = chunks.find((c) => c.content.includes("| Tier | Days |"))!;
    expect(withTable.content).toContain("| Tier 2 with a fairly long description | 2 |");
    expect(withTable.heading).toBe("Policy > 2. Annual leave");
    expect(withTable.pageStart).toBe(1);
  });

  it("splits huge tables by rows and repeats the header on every piece", () => {
    const chunks = chunkDocument([{ page: 1, markdown: "## Rates\n\n" + table(200) }]);
    expect(chunks.length).toBeGreaterThan(2);
    for (const c of chunks) {
      expect(c.content).toContain("| Tier | Days |\n| --- | --- |");
      expect(c.content.length).toBeLessThanOrEqual(3200);
    }
    const allRows = chunks.flatMap((c) => c.content.split("\n").filter((l) => l.startsWith("| Tier ") && !l.includes("Days")));
    expect(new Set(allRows).size).toBe(200);
  });

  it("joins a table that continues onto the next page", () => {
    const chunks = chunkDocument([
      { page: 4, markdown: "## Fees\n\n| Item | Fee |\n| --- | --- |\n| A | 10 |" },
      { page: 5, markdown: "| B | 20 |\n| C | 30 |\n\nEnd of fees." },
    ]);
    const c = chunks.find((x) => x.content.includes("| C | 30 |"))!;
    expect(c.content).toContain("| A | 10 |\n| B | 20 |");
    expect([c.pageStart, c.pageEnd]).toEqual([4, 5]);
  });

  it("never ends a chunk on a dangling heading", () => {
    const para = "Lorem ipsum dolor sit amet. ".repeat(60);
    const chunks = chunkDocument([{ page: null, markdown: `## A\n\n${para}\n\n## B\n\n${para}` }]);
    for (const c of chunks) expect(c.content.trim()).not.toMatch(/^#+ .+$(?![\s\S])/m);
    expect(chunks.find((c) => c.content.startsWith("## B"))).toBeDefined();
  });
});

describe("verifyTranscription", () => {
  const page = "Annual leave entitlement. Years of service 0-2 get 18 days, 3-5 get 21 days and 6+ get 24 days of leave each year.";
  it("accepts a faithful markdown reformat", () => {
    const md = "## Annual leave entitlement\n\n| Years of service | Days |\n| --- | --- |\n| 0-2 | 18 |\n| 3-5 | 21 |\n| 6+ | 24 |\n\nget days of leave each year";
    expect(verifyTranscription(page, md).status).toBe("verified");
  });
  it("rejects a transcription that changes a number", () => {
    const md = page.replace("21", "22");
    expect(verifyTranscription(page, md)).toMatchObject({ status: "mismatch" });
  });
  it("rejects a transcription that drops content", () => {
    expect(verifyTranscription(page, "Annual leave.")).toMatchObject({ status: "mismatch" });
  });
  it("flags pages with no text layer as unverifiable", () => {
    expect(verifyTranscription("", "anything").status).toBe("no_text_layer");
  });
});

describe("assertEmbeddings", () => {
  it("throws when the provider returns fewer vectors than inputs", () => {
    const v = Array(1024).fill(0);
    expect(() => assertEmbeddings([v], 3)).toThrow(/count mismatch/);
    expect(() => assertEmbeddings([v, v, v], 3)).not.toThrow();
  });
});
