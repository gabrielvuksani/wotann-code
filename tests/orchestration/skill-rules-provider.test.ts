import { describe, expect, it } from "vitest";

import { SkillRulesProvider } from "../../src/orchestration/skill-rules-provider.js";
import type { ToolRule } from "../../src/orchestration/tool-rules.js";

// Wave A3.2 — SkillRulesProvider lifecycle. The provider is the
// dynamic registry that resurrects the tool-rules path: skills and
// recipes contribute their declared rules per-session, the
// tool-flow-gate middleware reads them, and clearSession() drops
// state when a session ends.

describe("SkillRulesProvider", () => {
  it("returns an empty array for unknown sessions (honest stub)", () => {
    const p = new SkillRulesProvider();
    const rules = p.getRulesForSession("never-seen");
    expect(rules).toEqual([]);
  });

  it("setRulesForSession installs and replaces the session's rules", () => {
    const p = new SkillRulesProvider();
    const initialRules: readonly ToolRule[] = [{ kind: "init", tool: "Read" }];
    const replacementRules: readonly ToolRule[] = [
      { kind: "terminal", tool: "complete" },
    ];

    p.setRulesForSession("s1", initialRules);
    expect(p.getRulesForSession("s1")).toEqual(initialRules);

    p.setRulesForSession("s1", replacementRules);
    expect(p.getRulesForSession("s1")).toEqual(replacementRules);
  });

  it("setRulesForSession with [] removes the session", () => {
    const p = new SkillRulesProvider();
    p.setRulesForSession("s1", [{ kind: "init", tool: "Read" }]);
    expect(p.getSessionIds()).toContain("s1");
    p.setRulesForSession("s1", []);
    expect(p.getSessionIds()).not.toContain("s1");
  });

  it("addRulesFromSkill accumulates across distinct sources", () => {
    const p = new SkillRulesProvider();
    const skillA: readonly ToolRule[] = [{ kind: "init", tool: "Read" }];
    const skillB: readonly ToolRule[] = [{ kind: "terminal", tool: "commit" }];

    p.addRulesFromSkill("s1", "skill-a", skillA);
    p.addRulesFromSkill("s1", "skill-b", skillB);

    expect(p.getRulesForSession("s1")).toEqual([
      { kind: "init", tool: "Read" },
      { kind: "terminal", tool: "commit" },
    ]);
    expect(p.getSourceIds("s1")).toEqual(["skill-a", "skill-b"]);
  });

  it("addRulesFromSkill REPLACES (not appends) rules from the same source", () => {
    const p = new SkillRulesProvider();
    p.addRulesFromSkill("s1", "skill-a", [{ kind: "init", tool: "Read" }]);
    p.addRulesFromSkill("s1", "skill-a", [{ kind: "terminal", tool: "commit" }]);

    expect(p.getRulesForSession("s1")).toEqual([
      { kind: "terminal", tool: "commit" },
    ]);
  });

  it("addRulesFromSkill with [] removes ONLY that source's contribution", () => {
    const p = new SkillRulesProvider();
    p.addRulesFromSkill("s1", "skill-a", [{ kind: "init", tool: "Read" }]);
    p.addRulesFromSkill("s1", "skill-b", [{ kind: "terminal", tool: "commit" }]);
    p.addRulesFromSkill("s1", "skill-a", []);

    expect(p.getSourceIds("s1")).toEqual(["skill-b"]);
    expect(p.getRulesForSession("s1")).toEqual([
      { kind: "terminal", tool: "commit" },
    ]);
  });

  it("addRulesFromSkill with [] on the LAST source removes the session", () => {
    const p = new SkillRulesProvider();
    p.addRulesFromSkill("s1", "skill-a", [{ kind: "init", tool: "Read" }]);
    p.addRulesFromSkill("s1", "skill-a", []);
    expect(p.getSessionIds()).not.toContain("s1");
  });

  it("addRulesFromSkill rejects empty sourceId (QB#3 honest)", () => {
    const p = new SkillRulesProvider();
    expect(() =>
      p.addRulesFromSkill("s1", "", [{ kind: "init", tool: "Read" }]),
    ).toThrow(/sourceId/);
  });

  it("clearSession drops every source for the given session", () => {
    const p = new SkillRulesProvider();
    p.addRulesFromSkill("s1", "skill-a", [{ kind: "init", tool: "Read" }]);
    p.addRulesFromSkill("s1", "skill-b", [{ kind: "terminal", tool: "commit" }]);
    p.clearSession("s1");
    expect(p.getRulesForSession("s1")).toEqual([]);
    expect(p.getSessionIds()).not.toContain("s1");
  });

  it("isolates rules across sessions (QB#7 per-session state)", () => {
    const p = new SkillRulesProvider();
    p.addRulesFromSkill("s1", "skill-a", [{ kind: "init", tool: "Read" }]);
    p.addRulesFromSkill("s2", "skill-a", [{ kind: "terminal", tool: "commit" }]);

    expect(p.getRulesForSession("s1")).toEqual([{ kind: "init", tool: "Read" }]);
    expect(p.getRulesForSession("s2")).toEqual([
      { kind: "terminal", tool: "commit" },
    ]);

    p.clearSession("s1");
    expect(p.getRulesForSession("s2")).toEqual([
      { kind: "terminal", tool: "commit" },
    ]);
  });

  it("asProvider returns a callable bound to the instance", () => {
    const p = new SkillRulesProvider();
    p.addRulesFromSkill("s1", "skill-a", [{ kind: "init", tool: "Read" }]);
    const callable = p.asProvider();
    expect(callable("s1")).toEqual([{ kind: "init", tool: "Read" }]);
    expect(callable("missing")).toEqual([]);
  });

  it("returned arrays are frozen (immutable per QB#7)", () => {
    const p = new SkillRulesProvider();
    p.addRulesFromSkill("s1", "skill-a", [{ kind: "init", tool: "Read" }]);
    const rules = p.getRulesForSession("s1");
    expect(Object.isFrozen(rules)).toBe(true);
  });
});
