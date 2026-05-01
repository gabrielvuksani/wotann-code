import { describe, expect, it } from "vitest";

import {
  isNextToolAllowed,
  mergeRules,
  validateToolSequence,
  type ToolRule,
} from "../../src/orchestration/tool-rules.js";

describe("tool-rules validator", () => {
  describe("InitToolRule", () => {
    it("requires the first tool to match init", () => {
      const rules: ToolRule[] = [{ kind: "init", tool: "explore_dir" }];
      const v = validateToolSequence(["read_file"], rules);
      expect(v.kind).toBe("violation");
      if (v.kind === "violation") expect(v.atIndex).toBe(0);
    });

    it("accepts any of multiple init tools", () => {
      const rules: ToolRule[] = [
        { kind: "init", tool: "explore_dir" },
        { kind: "init", tool: "search_repo" },
      ];
      expect(validateToolSequence(["search_repo", "read_file"], rules).kind).toBe("ok");
      expect(validateToolSequence(["explore_dir"], rules).kind).toBe("ok");
      expect(validateToolSequence(["read_file"], rules).kind).toBe("violation");
    });

    it("is a no-op when no init rule exists", () => {
      expect(validateToolSequence(["any_tool"], []).kind).toBe("ok");
    });

    it("is a no-op for empty sequence", () => {
      const rules: ToolRule[] = [{ kind: "init", tool: "explore_dir" }];
      expect(validateToolSequence([], rules).kind).toBe("ok");
    });
  });

  describe("TerminalToolRule", () => {
    it("rejects tool calls after a terminal", () => {
      const rules: ToolRule[] = [{ kind: "terminal", tool: "commit" }];
      const v = validateToolSequence(["read_file", "commit", "edit_file"], rules);
      expect(v.kind).toBe("violation");
      if (v.kind === "violation") expect(v.atIndex).toBe(2);
    });

    it("allows terminal as the last tool", () => {
      const rules: ToolRule[] = [{ kind: "terminal", tool: "commit" }];
      expect(validateToolSequence(["read_file", "commit"], rules).kind).toBe("ok");
    });
  });

  describe("ContinueToolRule", () => {
    it("rejects disallowed transitions", () => {
      const rules: ToolRule[] = [
        { kind: "continue", after: "read_file", allowed: ["edit_file", "write_file"] },
      ];
      const v = validateToolSequence(["read_file", "delete_file"], rules);
      expect(v.kind).toBe("violation");
      if (v.kind === "violation") expect(v.atIndex).toBe(1);
    });

    it("accepts allowed transitions", () => {
      const rules: ToolRule[] = [
        { kind: "continue", after: "read_file", allowed: ["edit_file", "write_file"] },
      ];
      expect(validateToolSequence(["read_file", "edit_file"], rules).kind).toBe("ok");
      expect(validateToolSequence(["read_file", "write_file"], rules).kind).toBe("ok");
    });

    it("allows turn-end after continue rule (no next tool)", () => {
      const rules: ToolRule[] = [
        { kind: "continue", after: "read_file", allowed: ["edit_file"] },
      ];
      expect(validateToolSequence(["read_file"], rules).kind).toBe("ok");
    });
  });

  describe("ChildToolRule", () => {
    it("rejects child without parent", () => {
      const rules: ToolRule[] = [
        { kind: "child", parent: "explore_dir", child: "read_file" },
      ];
      const v = validateToolSequence(["read_file"], rules);
      expect(v.kind).toBe("violation");
      if (v.kind === "violation") expect(v.atIndex).toBe(0);
    });

    it("accepts child after parent", () => {
      const rules: ToolRule[] = [
        { kind: "child", parent: "explore_dir", child: "read_file" },
      ];
      expect(
        validateToolSequence(["explore_dir", "read_file"], rules).kind,
      ).toBe("ok");
    });
  });

  describe("isNextToolAllowed convenience wrapper", () => {
    it("checks proposed next tool against prior + rules", () => {
      const rules: ToolRule[] = [{ kind: "init", tool: "explore_dir" }];
      expect(isNextToolAllowed([], "explore_dir", rules).kind).toBe("ok");
      expect(isNextToolAllowed([], "read_file", rules).kind).toBe("violation");
      expect(isNextToolAllowed(["explore_dir"], "read_file", rules).kind).toBe("ok");
    });
  });

  describe("mergeRules", () => {
    it("flattens multiple rule arrays", () => {
      const a: ToolRule[] = [{ kind: "init", tool: "explore_dir" }];
      const b: ToolRule[] = [{ kind: "terminal", tool: "commit" }];
      const merged = mergeRules(a, b);
      expect(merged.length).toBe(2);
    });
  });

  describe("multi-rule interactions", () => {
    it("returns the first violation when multiple rules fail", () => {
      const rules: ToolRule[] = [
        { kind: "init", tool: "explore_dir" },
        { kind: "terminal", tool: "commit" },
      ];
      // Fails init AND would fail terminal; init fires first.
      const v = validateToolSequence(["read_file", "commit", "edit_file"], rules);
      expect(v.kind).toBe("violation");
      if (v.kind === "violation") expect(v.rule.kind).toBe("init");
    });

    it("a happy-path sequence under all 4 rule types passes", () => {
      const rules: ToolRule[] = [
        { kind: "init", tool: "explore_dir" },
        { kind: "child", parent: "explore_dir", child: "read_file" },
        { kind: "continue", after: "read_file", allowed: ["edit_file"] },
        { kind: "terminal", tool: "commit" },
      ];
      const seq = ["explore_dir", "read_file", "edit_file", "commit"];
      expect(validateToolSequence(seq, rules).kind).toBe("ok");
    });
  });
});
