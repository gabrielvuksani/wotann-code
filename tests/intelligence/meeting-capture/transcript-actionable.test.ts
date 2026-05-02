import { describe, it, expect } from "vitest";
import {
  extractActionable,
  TRANSCRIPT_SYSTEM_PROMPT,
  type TranscriptLlm,
} from "../../../src/intelligence/meeting-capture/transcript-actionable.js";

const transcript = `
Alice: Let's ship the feature next Monday.
Bob: I will own the migration script.
Carol: Decision — we'll roll out behind a flag.
`;

function constLlm(payload: string): TranscriptLlm {
  return async () => payload;
}

describe("transcript-actionable", () => {
  it("returns honest empty extraction for empty transcript", async () => {
    const out = await extractActionable("   ", constLlm("{}"));
    expect(out.attendees).toEqual([]);
    expect(out.actionItems).toEqual([]);
    expect(out.decisions).toEqual([]);
  });

  it("parses well-formed JSON output", async () => {
    const json = JSON.stringify({
      attendees: ["Alice", "Bob"],
      action_items: [
        { owner: "Bob", task: "write the migration", due_hint: "Monday" },
      ],
      decisions: [{ summary: "ship behind flag", made_by: "Carol" }],
    });
    const out = await extractActionable(transcript, constLlm(json));
    expect(out.attendees).toEqual(["Alice", "Bob"]);
    expect(out.actionItems[0]?.dueHint).toBe("Monday");
    expect(out.decisions[0]?.madeBy).toBe("Carol");
  });

  it("falls back to heuristic attendees when LLM omits them", async () => {
    const json = JSON.stringify({ action_items: [], decisions: [] });
    const out = await extractActionable(transcript, constLlm(json));
    expect(out.attendees).toContain("Alice");
    expect(out.attendees).toContain("Bob");
    expect(out.attendees).toContain("Carol");
  });

  it("tolerates fenced JSON output", async () => {
    const fenced = "```json\n" + JSON.stringify({ attendees: ["A"] }) + "\n```";
    const out = await extractActionable("A: hi", constLlm(fenced));
    expect(out.attendees).toEqual(["A"]);
  });

  it("returns empty extraction if LLM returns garbage", async () => {
    const out = await extractActionable("anything", constLlm("not json at all"));
    expect(out.actionItems).toEqual([]);
    expect(out.decisions).toEqual([]);
  });

  it("system prompt mentions JSON and the three keys", () => {
    expect(TRANSCRIPT_SYSTEM_PROMPT).toContain("JSON");
    expect(TRANSCRIPT_SYSTEM_PROMPT).toContain("attendees");
    expect(TRANSCRIPT_SYSTEM_PROMPT).toContain("action_items");
    expect(TRANSCRIPT_SYSTEM_PROMPT).toContain("decisions");
  });
});
