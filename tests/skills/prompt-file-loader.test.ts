import { describe, it, expect } from "vitest";

import {
  parseFrontmatter,
  buildPromptFile,
  loadPromptRegistry,
  type PromptFileFs,
} from "../../src/skills/prompt-file-loader.js";

describe("prompt-file-loader", () => {
  it("parses an empty file as no-frontmatter, full body", () => {
    const out = parseFrontmatter("Hello world");
    expect(out.fields).toEqual({});
    expect(out.body).toBe("Hello world");
  });

  it("parses a frontmatter block and trims the body", () => {
    const raw = ['---', 'name: foo', 'description: do the foo', '---', '', 'Body line 1.'].join(
      "\n",
    );
    const out = parseFrontmatter(raw);
    expect(out.fields["name"]).toBe("foo");
    expect(out.fields["description"]).toBe("do the foo");
    expect(out.body).toBe("Body line 1.");
  });

  it("strips matching quotes from frontmatter values", () => {
    const raw = ['---', 'description: "quoted value"', "---", "body"].join("\n");
    const out = parseFrontmatter(raw);
    expect(out.fields["description"]).toBe("quoted value");
  });

  it("buildPromptFile uses defaultName and synthesises description", () => {
    const file = buildPromptFile("/tmp/x.md", "myprompt", "Bare body, no frontmatter.");
    expect(file.name).toBe("myprompt");
    expect(file.description).toBe("Run the myprompt prompt");
    expect(file.body).toBe("Bare body, no frontmatter.");
    expect(file.metadata).toEqual({});
    expect(file.assets).toEqual([]);
  });

  it("buildPromptFile hoists name + description out of metadata", () => {
    const raw = [
      "---",
      "name: real-name",
      "description: real-desc",
      "tags: a,b",
      "---",
      "body",
    ].join("\n");
    const file = buildPromptFile("/p.md", "fallback", raw);
    expect(file.name).toBe("real-name");
    expect(file.description).toBe("real-desc");
    expect(file.metadata["tags"]).toBe("a,b");
    expect(file.metadata["name"]).toBeUndefined();
    expect(file.metadata["description"]).toBeUndefined();
  });

  it("hoists prompt-local bundled image/assets out of metadata", () => {
    const raw = [
      "---",
      "name: visual-review",
      "description: review an image",
      "images: screenshots/a.png, screenshots/b.png",
      "---",
      "body",
    ].join("\n");
    const file = buildPromptFile("/p.md", "fallback", raw);

    expect(file.assets).toEqual(["screenshots/a.png", "screenshots/b.png"]);
    expect(file.metadata["images"]).toBeUndefined();
  });

  it("loadPromptRegistry skips non-matching files and reads the rest", () => {
    const fs: PromptFileFs = {
      readDir: () => ["one.md", "two.prompt", "three.txt", "ignore.bin", "skip.md"],
      readFile: (path) => {
        if (path.endsWith("skip.md")) return null;
        if (path.endsWith("one.md")) return "---\nname: one\n---\nbody1";
        if (path.endsWith("two.prompt")) return "body2";
        if (path.endsWith("three.txt")) return "body3";
        return null;
      },
    };
    const reg = loadPromptRegistry("/dir", fs);
    expect(reg.files.length).toBe(3);
    expect(reg.byName.get("one")?.body).toBe("body1");
    expect(reg.byName.get("two")?.body).toBe("body2");
    expect(reg.byName.get("three")?.body).toBe("body3");
    expect(reg.byName.has("ignore")).toBe(false);
    expect(reg.byName.has("skip")).toBe(false);
  });

  it("returned registry is frozen", () => {
    const fs: PromptFileFs = { readDir: () => [], readFile: () => null };
    const reg = loadPromptRegistry("/d", fs);
    expect(Object.isFrozen(reg)).toBe(true);
    expect(Object.isFrozen(reg.files)).toBe(true);
  });
});
