/**
 * Round 64 wire test (zombie #22) — verifies that the Granola-style
 * `extractActionable` from src/intelligence/meeting-capture/transcript-actionable
 * is reachable through the already-wired
 * src/intelligence/action-item-extractor.ts barrel.
 *
 * Before this wire, transcript-actionable.ts had no production
 * importer outside its own test. With the wire, every consumer of
 * action-item-extractor (e.g. daemon/rpc-handlers/intelligence-rpc.ts)
 * automatically reaches the transcript extractor too.
 */
import { describe, it, expect } from "vitest";

// Critical: import EVERYTHING through action-item-extractor.ts so the
// test fails if the re-export ever gets unwired.
import {
  extractActionable,
  TRANSCRIPT_SYSTEM_PROMPT,
  type TranscriptLlm,
  type TranscriptExtraction,
  type TranscriptActionItem,
  type DecisionRecord,
  // Also confirm the original extractor exports still resolve.
  extractActionItems,
} from "../../src/intelligence/action-item-extractor.js";

describe("Round 64 — transcript-actionable re-export wire", () => {
  it("extractActionable is reachable through the action-item-extractor barrel", () => {
    expect(typeof extractActionable).toBe("function");
    expect(typeof TRANSCRIPT_SYSTEM_PROMPT).toBe("string");
    expect(TRANSCRIPT_SYSTEM_PROMPT).toContain("attendees");
  });

  it("re-exported function works end-to-end", async () => {
    const llm: TranscriptLlm = async () =>
      JSON.stringify({
        attendees: ["Alice"],
        action_items: [{ owner: "Alice", task: "write the doc" }],
        decisions: [],
      });
    const out: TranscriptExtraction = await extractActionable("Alice: hi", llm);
    expect(out.attendees).toEqual(["Alice"]);
    expect(out.actionItems).toHaveLength(1);
    const item: TranscriptActionItem | undefined = out.actionItems[0];
    expect(item?.owner).toBe("Alice");
    expect(item?.task).toBe("write the doc");
  });

  it("the existing action-item-extractor surface still works (no regression)", async () => {
    const items = await extractActionItems("Bob will ship the patch by Tuesday.");
    expect(items.length).toBeGreaterThan(0);
    // ActionItem from the canonical extractor has owner/action/due fields.
    expect(items[0]?.owner).toBe("Bob");
  });

  it("DecisionRecord re-export resolves at runtime", async () => {
    const llm: TranscriptLlm = async () =>
      JSON.stringify({
        attendees: [],
        action_items: [],
        decisions: [{ summary: "ship behind a flag", made_by: "Carol" }],
      });
    const out = await extractActionable("anything", llm);
    expect(out.decisions).toHaveLength(1);
    const d: DecisionRecord | undefined = out.decisions[0];
    expect(d?.summary).toBe("ship behind a flag");
    expect(d?.madeBy).toBe("Carol");
  });

  it("type aliasing avoids the ActionItem name collision", () => {
    // The original ActionItem (action/owner/due/confidence) and the
    // transcript variant (owner/task/dueHint) are STRUCTURALLY
    // different. The re-export aliases the latter to
    // TranscriptActionItem so callers can use both in the same scope.
    const a1: TranscriptActionItem = { owner: "X", task: "Y" };
    expect(a1.owner).toBe("X");
    // Type assignability check — these are different shapes.
    expect("dueHint" in a1).toBe(false);
  });
});
