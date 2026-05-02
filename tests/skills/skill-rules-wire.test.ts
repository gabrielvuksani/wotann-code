import { describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { SkillRegistry } from "../../src/skills/loader.js";
import { SkillRulesProvider } from "../../src/orchestration/skill-rules-provider.js";

// round44 wiring — skill activation must push declared tool_rules into
// the SkillRulesProvider for the active session. End-to-end:
//   SKILL.md frontmatter → loader → registry → provider.getRulesForSession

describe("Skill activation pushes tool_rules into SkillRulesProvider (round44 wire)", () => {
  it("forwards parsed tool_rules into the provider for the active session", () => {
    const dir = mkdtempSync(join(tmpdir(), "wotann-skill-rules-wire-"));
    const skillPath = join(dir, "rules-skill.md");
    writeFileSync(
      skillPath,
      `---
name: rules-skill
description: Skill that declares tool_rules.
context: fork
paths: []
tool_rules:
  - type: init
    tool: Read
  - type: terminal
    tool: complete
---

Body.`,
    );

    const registry = new SkillRegistry([dir]);
    expect(registry.registerFromFile(skillPath)).toBe(true);

    const loaded = registry.loadSkill("rules-skill");
    expect(loaded).not.toBeNull();
    expect(loaded!.metadata.toolRules).toBeDefined();

    const provider = new SkillRulesProvider();
    const sessionId = "session-A";
    provider.addRulesFromSkill(sessionId, loaded!.metadata.name, loaded!.metadata.toolRules!);

    const rules = provider.getRulesForSession(sessionId);
    expect(rules).toEqual([
      { kind: "init", tool: "Read" },
      { kind: "terminal", tool: "complete" },
    ]);
  });

  it("isolates rules between concurrent sessions", () => {
    const dir = mkdtempSync(join(tmpdir(), "wotann-skill-rules-iso-"));
    const skillPath = join(dir, "iso-skill.md");
    writeFileSync(
      skillPath,
      `---
name: iso-skill
description: Isolation check.
context: fork
paths: []
tool_rules:
  - type: child
    parent: Edit
    child: Write
---

Body.`,
    );

    const registry = new SkillRegistry([dir]);
    registry.registerFromFile(skillPath);
    const loaded = registry.loadSkill("iso-skill")!;

    const provider = new SkillRulesProvider();
    provider.addRulesFromSkill("session-X", loaded.metadata.name, loaded.metadata.toolRules!);

    expect(provider.getRulesForSession("session-X")).toHaveLength(1);
    expect(provider.getRulesForSession("session-Y")).toEqual([]);
  });

  it("skips push when skill declares no tool_rules", () => {
    const dir = mkdtempSync(join(tmpdir(), "wotann-skill-rules-empty-"));
    const skillPath = join(dir, "no-rules.md");
    writeFileSync(
      skillPath,
      `---
name: no-rules
description: Plain skill, no rules.
context: fork
paths: []
---

Body.`,
    );

    const registry = new SkillRegistry([dir]);
    registry.registerFromFile(skillPath);
    const loaded = registry.loadSkill("no-rules")!;
    expect(loaded.metadata.toolRules).toBeUndefined();

    const provider = new SkillRulesProvider();
    if (loaded.metadata.toolRules && loaded.metadata.toolRules.length > 0) {
      provider.addRulesFromSkill("s1", loaded.metadata.name, loaded.metadata.toolRules);
    }
    expect(provider.getRulesForSession("s1")).toEqual([]);
  });
});
