import { describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { parseToolRulesFrontmatter } from "../../src/skills/tool-rules-parser.js";
import { SkillRegistry } from "../../src/skills/loader.js";

// Wave A3.2 — frontmatter-level tool_rules parsing for skills.
//
// QB#3 honest stubs: malformed inputs throw. Backward-compat:
// skills without `tool_rules` continue to load.

describe("parseToolRulesFrontmatter", () => {
  it("returns undefined when the field is absent", () => {
    expect(parseToolRulesFrontmatter(undefined)).toBeUndefined();
    expect(parseToolRulesFrontmatter(null)).toBeUndefined();
  });

  it("parses InitToolRule {type: init, tool: Read}", () => {
    const rules = parseToolRulesFrontmatter([{ type: "init", tool: "Read" }]);
    expect(rules).toEqual([{ kind: "init", tool: "Read" }]);
  });

  it("parses TerminalToolRule {type: terminal, tool: complete}", () => {
    const rules = parseToolRulesFrontmatter([{ type: "terminal", tool: "complete" }]);
    expect(rules).toEqual([{ kind: "terminal", tool: "complete" }]);
  });

  it("parses ContinueToolRule in TYPE-shaped form", () => {
    const rules = parseToolRulesFrontmatter([
      { type: "continue", after: "Read", allowed: ["Edit", "Write"] },
    ]);
    expect(rules).toEqual([
      { kind: "continue", after: "Read", allowed: ["Edit", "Write"] },
    ]);
  });

  it("parses ContinueToolRule in AUTHOR-shaped form (tool may run after one parent)", () => {
    const rules = parseToolRulesFrontmatter([
      { type: "continue", tool: "Edit", after: ["Read"] },
    ]);
    expect(rules).toEqual([
      { kind: "continue", after: "Read", allowed: ["Edit"] },
    ]);
  });

  it("parses ChildToolRule in TYPE-shaped form", () => {
    const rules = parseToolRulesFrontmatter([
      { type: "child", parent: "Edit", child: "Write" },
    ]);
    expect(rules).toEqual([{ kind: "child", parent: "Edit", child: "Write" }]);
  });

  it("parses ChildToolRule in AUTHOR-shaped form (tool: child)", () => {
    const rules = parseToolRulesFrontmatter([
      { type: "child", tool: "Write", parent: "Edit" },
    ]);
    expect(rules).toEqual([{ kind: "child", parent: "Edit", child: "Write" }]);
  });

  it("freezes the returned array (immutable per QB#7)", () => {
    const rules = parseToolRulesFrontmatter([{ type: "init", tool: "Read" }]);
    expect(Object.isFrozen(rules)).toBe(true);
  });

  // ── Malformed-input cases (QB#3 honest stubs — must throw) ────

  it("throws when tool_rules is not an array", () => {
    expect(() => parseToolRulesFrontmatter("not-an-array")).toThrow(/array/);
    expect(() => parseToolRulesFrontmatter({ type: "init" })).toThrow(/array/);
  });

  it("throws when an entry is not an object", () => {
    expect(() => parseToolRulesFrontmatter(["bare-string"])).toThrow(/mapping/);
    expect(() => parseToolRulesFrontmatter([null])).toThrow(/mapping/);
  });

  it("throws on an unknown rule type", () => {
    expect(() => parseToolRulesFrontmatter([{ type: "unknown" }])).toThrow(
      /must be one of/,
    );
  });

  it("throws when init.tool is missing or empty", () => {
    expect(() => parseToolRulesFrontmatter([{ type: "init" }])).toThrow(
      /\.tool/,
    );
    expect(() => parseToolRulesFrontmatter([{ type: "init", tool: "" }])).toThrow(
      /\.tool/,
    );
  });

  it("throws when terminal.tool is missing", () => {
    expect(() => parseToolRulesFrontmatter([{ type: "terminal" }])).toThrow(
      /\.tool/,
    );
  });

  it("throws when continue rule has neither valid form", () => {
    expect(() =>
      parseToolRulesFrontmatter([{ type: "continue", tool: "Edit" }]),
    ).toThrow(/continue/);
  });

  it("throws when continue.allowed contains an empty string", () => {
    expect(() =>
      parseToolRulesFrontmatter([
        { type: "continue", after: "Read", allowed: [""] },
      ]),
    ).toThrow(/allowed/);
  });

  it("throws when child.parent is missing", () => {
    expect(() =>
      parseToolRulesFrontmatter([{ type: "child", child: "Write" }]),
    ).toThrow(/parent/);
  });

  it("error message points at the offending index (field-pointing)", () => {
    expect(() =>
      parseToolRulesFrontmatter([
        { type: "init", tool: "Read" },
        { type: "init" }, // index 1 missing tool
      ]),
    ).toThrow(/tool_rules\[1\]/);
  });
});

// ── Skill-loader integration ────────────────────────────

describe("SkillRegistry — tool_rules in skill frontmatter", () => {
  it("loads a skill that declares tool_rules and exposes them via metadata", () => {
    const dir = mkdtempSync(join(tmpdir(), "wotann-skill-toolrules-"));
    const skillPath = join(dir, "example.md");
    writeFileSync(
      skillPath,
      `---
name: example-with-rules
description: Skill that declares tool flow rules.
context: fork
paths: []
tool_rules:
  - type: init
    tool: Read
  - type: terminal
    tool: complete
---

# Example

Body.`,
    );

    const registry = new SkillRegistry([dir]);
    const ok = registry.registerFromFile(skillPath);
    expect(ok).toBe(true);

    const meta = registry.getSkill("example-with-rules");
    expect(meta).toBeDefined();
    expect(meta!.toolRules).toEqual([
      { kind: "init", tool: "Read" },
      { kind: "terminal", tool: "complete" },
    ]);
  });

  it("loads a skill WITHOUT tool_rules (backward-compat)", () => {
    const dir = mkdtempSync(join(tmpdir(), "wotann-skill-no-rules-"));
    const skillPath = join(dir, "plain.md");
    writeFileSync(
      skillPath,
      `---
name: plain-skill
description: No tool_rules field.
context: fork
paths: []
---

Body.`,
    );

    const registry = new SkillRegistry([dir]);
    const ok = registry.registerFromFile(skillPath);
    expect(ok).toBe(true);

    const meta = registry.getSkill("plain-skill");
    expect(meta).toBeDefined();
    expect(meta!.toolRules).toBeUndefined();
  });

  it("registerFromFile throws when tool_rules is malformed (no silent drop)", () => {
    const dir = mkdtempSync(join(tmpdir(), "wotann-skill-bad-rules-"));
    const skillPath = join(dir, "bad.md");
    writeFileSync(
      skillPath,
      `---
name: bad-rules
description: Malformed tool_rules.
context: fork
paths: []
tool_rules:
  - type: nonsense
---

Body.`,
    );

    const registry = new SkillRegistry([dir]);
    expect(() => registry.registerFromFile(skillPath)).toThrow(
      /tool_rules/,
    );
  });
});
