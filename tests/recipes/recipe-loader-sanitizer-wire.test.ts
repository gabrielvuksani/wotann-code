import { describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { parseRecipeYaml, loadRecipeFromFile } from "../../src/recipes/recipe-loader.js";

// round50 wiring — sanitizeSkillInput must be applied to recipe content
// before YAML parsing, not just available as an unused module.

describe("recipe-loader sanitizes content on parse (round50 wire)", () => {
  it("strips null bytes from raw YAML before parsing", () => {
    const yaml = `version: 1
id: clean-id\x00\x00
title: My\x00Recipe
instructions: do the thing
parameters: []
steps:
  - type: read
    path: ./README.md
`;
    const result = parseRecipeYaml(yaml);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.recipe.id).toBe("clean-id");
    expect(result.recipe.title).toBe("MyRecipe");
  });

  it("strips zero-width chars from YAML before parsing", () => {
    const yaml = `version: 1
id: zw-recipe
title: Zero​Width
instructions: ok
parameters: []
steps:
  - type: bash
    cmd: echo hi
`;
    const result = parseRecipeYaml(yaml);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.recipe.title).toBe("ZeroWidth");
  });

  it("loadRecipeFromFile sanitizes a file with embedded control chars", async () => {
    const dir = mkdtempSync(join(tmpdir(), "wotann-recipe-sanitize-"));
    const recipePath = join(dir, "dirty-recipe.yaml");
    writeFileSync(
      recipePath,
      `version: 1
id: dirty\x07id
title: Dirty\x08Title
instructions: cleaned
parameters: []
steps:
  - type: prompt
    text: hi
`,
    );

    const result = await loadRecipeFromFile(recipePath);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.recipe.id).toBe("dirtyid");
    expect(result.recipe.title).toBe("DirtyTitle");
  });
});
