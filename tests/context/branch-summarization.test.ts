import { describe, expect, it, vi } from "vitest";
import {
  branchify,
  compactByBranchSummarization,
  mergeBranchSummaries,
  summarizeBranches,
  type BranchableMessage,
  type SummarizeFn,
} from "../../src/context/branch-summarization.js";

function userMsg(content: string, ts = 1): BranchableMessage {
  return { role: "user", content, timestamp: ts };
}

function assistantMsg(content: string, ts = 1): BranchableMessage {
  return { role: "assistant", content, timestamp: ts };
}

function toolMsg(content: string, ts = 1, type: string = "tool-call"): BranchableMessage {
  return { role: "tool", content, timestamp: ts, type };
}

describe("branchify", () => {
  it("returns empty for empty input", () => {
    expect(branchify([])).toEqual([]);
  });

  it("returns one branch for single message", () => {
    const r = branchify([userMsg("hello")]);
    expect(r).toHaveLength(1);
    expect(r[0]?.startTurn).toBe(0);
    expect(r[0]?.endTurn).toBe(0);
  });

  it("keeps consecutive non-tool messages in one branch", () => {
    const r = branchify([userMsg("hi"), assistantMsg("hello"), userMsg("how are you")]);
    expect(r).toHaveLength(1);
    expect(r[0]?.messages).toHaveLength(3);
  });

  it("splits when tool messages start", () => {
    const r = branchify([userMsg("hi"), toolMsg("read file"), assistantMsg("done")]);
    expect(r).toHaveLength(3);
    expect(r[0]?.messages).toHaveLength(1);
    expect(r[1]?.messages).toHaveLength(1);
    expect(r[2]?.messages).toHaveLength(1);
  });

  it("splits at every tool boundary transition", () => {
    const r = branchify([
      userMsg("question"),
      toolMsg("read"),
      toolMsg("write"),
      assistantMsg("response"),
      toolMsg("read again"),
      assistantMsg("final"),
    ]);
    // user → tool×2 → assistant → tool → assistant = 4 transitions = 5 branches
    expect(r).toHaveLength(5);
  });

  it("groups consecutive tool messages into one branch", () => {
    const r = branchify([toolMsg("a"), toolMsg("b"), toolMsg("c")]);
    expect(r).toHaveLength(1);
    expect(r[0]?.messages).toHaveLength(3);
  });

  it("preserves original turn indices", () => {
    const msgs = [userMsg("0"), toolMsg("1"), userMsg("2"), userMsg("3")];
    const r = branchify(msgs);
    expect(r).toHaveLength(3);
    expect(r[0]?.startTurn).toBe(0);
    expect(r[0]?.endTurn).toBe(0);
    expect(r[1]?.startTurn).toBe(1);
    expect(r[1]?.endTurn).toBe(1);
    expect(r[2]?.startTurn).toBe(2);
    expect(r[2]?.endTurn).toBe(3);
  });

  it("freezes branches and their messages", () => {
    const r = branchify([userMsg("hi")]);
    expect(Object.isFrozen(r)).toBe(true);
    expect(Object.isFrozen(r[0])).toBe(true);
  });

  it("recognizes tool-result type and role:tool both as boundaries", () => {
    const r = branchify([
      userMsg("a"),
      { role: "assistant", content: "b", timestamp: 1, type: "tool_result" },
      { role: "tool", content: "c", timestamp: 1 },
    ]);
    expect(r).toHaveLength(2);
    expect(r[0]?.messages).toHaveLength(1);
    expect(r[1]?.messages).toHaveLength(2);
  });
});

describe("summarizeBranches", () => {
  it("summarizes each branch independently", async () => {
    const branches = branchify([userMsg("a"), toolMsg("b"), assistantMsg("c")]);
    const summarizer: SummarizeFn = async (text) => `summary of branch with text: ${text.length} chars`;
    const summaries = await summarizeBranches(branches, summarizer);
    expect(summaries).toHaveLength(3);
    expect(summaries[0]?.branchIndex).toBe(0);
    expect(summaries[1]?.branchIndex).toBe(1);
    expect(summaries[2]?.branchIndex).toBe(2);
  });

  it("respects concurrency option", async () => {
    const branches = branchify([
      userMsg("a"),
      toolMsg("b"),
      userMsg("c"),
      toolMsg("d"),
      userMsg("e"),
    ]);
    const order: number[] = [];
    let active = 0;
    let maxActive = 0;
    const summarizer: SummarizeFn = async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((r) => setTimeout(r, 10));
      active -= 1;
      order.push(1);
      return "summarized";
    };
    await summarizeBranches(branches, summarizer, { concurrency: 3 });
    expect(maxActive).toBeGreaterThanOrEqual(2);
    expect(maxActive).toBeLessThanOrEqual(3);
  });

  it("preserves branch order in output", async () => {
    const branches = branchify([userMsg("a"), toolMsg("b"), userMsg("c"), toolMsg("d")]);
    const summarizer: SummarizeFn = async (text) => text.slice(0, 30);
    const r = await summarizeBranches(branches, summarizer, { concurrency: 4 });
    for (let i = 0; i < r.length - 1; i += 1) {
      expect(r[i]!.startTurn).toBeLessThanOrEqual(r[i + 1]!.startTurn);
    }
  });

  it("trims whitespace from summaries", async () => {
    const branches = branchify([userMsg("a")]);
    const summarizer: SummarizeFn = async () => "   padded   ";
    const r = await summarizeBranches(branches, summarizer);
    expect(r[0]?.summary).toBe("padded");
  });
});

describe("mergeBranchSummaries", () => {
  it("returns empty for empty input", () => {
    expect(mergeBranchSummaries([])).toBe("");
  });

  it("formats each summary with branch number and turn range", () => {
    const merged = mergeBranchSummaries([
      { branchIndex: 0, startTurn: 0, endTurn: 2, summary: "first part" },
      { branchIndex: 1, startTurn: 3, endTurn: 5, summary: "second part" },
    ]);
    expect(merged).toContain("Branch 1");
    expect(merged).toContain("turns 0-2");
    expect(merged).toContain("first part");
    expect(merged).toContain("Branch 2");
    expect(merged).toContain("turns 3-5");
  });
});

describe("compactByBranchSummarization", () => {
  it("composes branchify + summarize + merge", async () => {
    const messages = [userMsg("question"), toolMsg("call"), assistantMsg("answer")];
    const summarizer = vi.fn().mockResolvedValue("placeholder summary");
    const merged = await compactByBranchSummarization(messages, summarizer);
    expect(summarizer).toHaveBeenCalledTimes(3);
    expect(merged).toContain("Branch 1");
    expect(merged).toContain("Branch 2");
    expect(merged).toContain("Branch 3");
  });

  it("returns empty string for empty input", async () => {
    const summarizer: SummarizeFn = async () => "should not run";
    const merged = await compactByBranchSummarization([], summarizer);
    expect(merged).toBe("");
  });
});
