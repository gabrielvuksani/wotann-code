import { describe, it, expect } from "vitest";
import {
  parseAgentSkillFile,
  renderAgentSkillFile,
  validateAgentSkill,
} from "../../src/skills/skill-standard.js";

describe("skill-standard — agentskills.io SKILL.md format", () => {
  it("parses a minimal valid file", () => {
    const content = `---
name: example-skill
description: A tiny skill for the test suite
---

Hello world.`;
    const skill = parseAgentSkillFile(content, "example.md");
    expect(skill).not.toBeNull();
    expect(skill!.name).toBe("example-skill");
    expect(skill!.description).toBe("A tiny skill for the test suite");
    expect(skill!.body).toBe("Hello world.");
  });

  it("returns null when the file lacks frontmatter", () => {
    expect(parseAgentSkillFile("Just body, no fences.", "x.md")).toBeNull();
  });

  it("returns null when frontmatter omits required fields", () => {
    const content = `---
version: 1.0.0
---
Body.`;
    expect(parseAgentSkillFile(content, "x.md")).toBeNull();
  });

  it("parses array-valued fields", () => {
    const content = `---
name: multi
description: Multi-field skill
triggers: [search code, find symbol]
requires: [ripgrep, grep]
---

Body.`;
    const skill = parseAgentSkillFile(content, "x.md");
    expect(skill).not.toBeNull();
    expect(skill!.triggers).toEqual(["search code", "find symbol"]);
    expect(skill!.requires).toEqual(["ripgrep", "grep"]);
  });

  it("parses inline object author", () => {
    const content = `---
name: auth
description: Authored skill
author: {name: Jane, email: jane@example.com}
---

Body.`;
    const skill = parseAgentSkillFile(content, "x.md");
    expect(skill).not.toBeNull();
    expect(skill!.author?.name).toBe("Jane");
    expect(skill!.author?.email).toBe("jane@example.com");
  });

  it("parses rich cross-ecosystem metadata aliases and YAML block arrays", () => {
    const content = `---
name: rich-skill
description: Rich portable skill
tags:
  - research
  - multimodal
input_modes:
  - text
  - image
output-modes: [markdown, patch]
allowed-tools: [Read, Bash]
mcp_servers: [filesystem, playwright]
providers: [openai, anthropic]
models: [gpt-5.5, claude-opus-4.7]
compatibility:
  surfaces:
    - tui
    - ios
  runtimes: [node]
---

Body.`;
    const skill = parseAgentSkillFile(content, "rich/SKILL.md");
    expect(skill).not.toBeNull();
    expect(skill!.tags).toEqual(["research", "multimodal"]);
    expect(skill!.inputModes).toEqual(["text", "image"]);
    expect(skill!.outputModes).toEqual(["markdown", "patch"]);
    expect(skill!.allowedTools).toEqual(["Read", "Bash"]);
    expect(skill!.mcpServers).toEqual(["filesystem", "playwright"]);
    expect(skill!.providers).toEqual(["openai", "anthropic"]);
    expect(skill!.models).toEqual(["gpt-5.5", "claude-opus-4.7"]);
    expect(skill!.compatibility?.surfaces).toEqual(["tui", "ios"]);
    expect(skill!.compatibility?.runtimes).toEqual(["node"]);
  });

  it("accepts all three tiers", () => {
    for (const tier of ["system", "curated", "experimental"]) {
      const content = `---
name: tier-${tier}
description: testing tier ${tier}
tier: ${tier}
---
Body.`;
      const skill = parseAgentSkillFile(content, "x.md");
      expect(skill?.tier).toBe(tier);
    }
  });

  it("roundtrips through renderAgentSkillFile", () => {
    const original = `---
name: roundtrip
description: Test roundtrip
version: 1.2.3
license: MIT
tier: curated
---

Body content here.`;
    const parsed = parseAgentSkillFile(original, "x.md");
    expect(parsed).not.toBeNull();
    const rendered = renderAgentSkillFile(parsed!);
    const reparsed = parseAgentSkillFile(rendered, "x.md");
    expect(reparsed?.name).toBe(parsed!.name);
    expect(reparsed?.description).toBe(parsed!.description);
    expect(reparsed?.version).toBe(parsed!.version);
    expect(reparsed?.license).toBe(parsed!.license);
    expect(reparsed?.tier).toBe(parsed!.tier);
    expect(reparsed?.body).toBe(parsed!.body);
  });

  it("roundtrips rich metadata through renderAgentSkillFile", () => {
    const original = `---
name: rich-roundtrip
description: Rich roundtrip skill
tags: [documents, slides]
allowed_tools: [Read, Write]
input_modes: [pdf, pptx]
output_modes: [markdown, pptx]
mcp_servers: [filesystem]
compatibility:
  surfaces: [tui, ios, desktop]
  runtimes: [node]
---

Body content here.`;
    const parsed = parseAgentSkillFile(original, "x.md");
    expect(parsed).not.toBeNull();
    const reparsed = parseAgentSkillFile(renderAgentSkillFile(parsed!), "x.md");
    expect(reparsed?.tags).toEqual(["documents", "slides"]);
    expect(reparsed?.allowedTools).toEqual(["Read", "Write"]);
    expect(reparsed?.inputModes).toEqual(["pdf", "pptx"]);
    expect(reparsed?.outputModes).toEqual(["markdown", "pptx"]);
    expect(reparsed?.mcpServers).toEqual(["filesystem"]);
    expect(reparsed?.compatibility?.surfaces).toEqual(["tui", "ios", "desktop"]);
    expect(reparsed?.compatibility?.runtimes).toEqual(["node"]);
  });

  it("validateAgentSkill surfaces real problems", () => {
    const bad = {
      name: "",
      description: "x",
      body: "",
      sourcePath: "x.md",
    };
    const problems = validateAgentSkill(bad);
    expect(problems.length).toBeGreaterThan(0);
    expect(problems.some((p) => p.toLowerCase().includes("name"))).toBe(true);
    expect(problems.some((p) => p.toLowerCase().includes("body"))).toBe(true);
  });
});
