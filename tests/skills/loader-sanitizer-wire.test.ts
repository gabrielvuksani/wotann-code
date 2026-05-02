import { describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { SkillRegistry } from "../../src/skills/loader.js";

// round50 wiring — sanitizeSkillInput must be applied to skill content
// at the loader's read site, not just available as an unused module.

describe("SkillRegistry sanitizes skill content on load (round50 wire)", () => {
  it("strips null bytes embedded in skill body before parsing", () => {
    const dir = mkdtempSync(join(tmpdir(), "wotann-skill-sanitize-"));
    const skillPath = join(dir, "dirty-skill.md");
    writeFileSync(
      skillPath,
      `---
name: dirty-skill
description: Has\x00null bytes\x00everywhere.
context: fork
paths: []
---

Body with\x00null bytes\x00should\x00not survive.`,
    );

    const registry = new SkillRegistry([dir]);
    const ok = registry.registerFromFile(skillPath);
    expect(ok).toBe(true);

    const loaded = registry.loadSkill("dirty-skill");
    expect(loaded).not.toBeNull();
    expect(loaded!.content.includes("\x00")).toBe(false);
    expect(loaded!.metadata.description.includes("\x00")).toBe(false);
  });

  it("strips zero-width and BOM characters from frontmatter", () => {
    const dir = mkdtempSync(join(tmpdir(), "wotann-skill-zw-"));
    const skillPath = join(dir, "zw-skill.md");
    writeFileSync(
      skillPath,
      `﻿---
name: zw-skill
description: Zero​width‌chars.
context: fork
paths: []
---

Body.`,
    );

    const registry = new SkillRegistry([dir]);
    const ok = registry.registerFromFile(skillPath);
    expect(ok).toBe(true);

    const loaded = registry.loadSkill("zw-skill");
    expect(loaded).not.toBeNull();
    expect(loaded!.content.includes("﻿")).toBe(false);
    expect(loaded!.content.includes("​")).toBe(false);
    expect(loaded!.metadata.description).toBe("Zerowidthchars.");
  });

  it("strips disallowed control characters (BEL, BS, DEL)", () => {
    const dir = mkdtempSync(join(tmpdir(), "wotann-skill-ctl-"));
    const skillPath = join(dir, "ctl-skill.md");
    writeFileSync(
      skillPath,
      `---
name: ctl-skill
description: Has\x07control\x08chars\x7Fhere.
context: fork
paths: []
---

Body.`,
    );

    const registry = new SkillRegistry([dir]);
    const ok = registry.registerFromFile(skillPath);
    expect(ok).toBe(true);

    const loaded = registry.loadSkill("ctl-skill");
    expect(loaded).not.toBeNull();
    expect(loaded!.metadata.description).toBe("Hascontrolcharshere.");
  });
});
