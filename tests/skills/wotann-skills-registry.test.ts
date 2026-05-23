import { describe, it, expect } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { SCIENTIFIC_AGENT_SKILLS } from "../../src/skills/scientific-skills.generated.js";
import {
  WOTANN_SKILLS,
  WOTANN_SKILL_COUNT,
  findSkillById,
  skillsByCategory,
  matchSkillsByTrigger,
  listCategories,
} from "../../src/skills/wotann-skills-registry.js";

const PROJECT_ROOT = process.cwd();
const SCIENTIFIC_SKILLS_ROOT = resolve(PROJECT_ROOT, "skills/scientific");
const MANUAL_SCIENTIFIC_ALIAS_COUNT = 10;

describe("WOTANN_SKILLS registry", () => {
  it("exports the curated skills registry (Tier 12 batch D + anthropic-imports)", () => {
    expect(WOTANN_SKILL_COUNT).toBeGreaterThanOrEqual(10);
    expect(WOTANN_SKILLS).toHaveLength(WOTANN_SKILL_COUNT);
  });

  it("every skill has the required fields", () => {
    for (const skill of WOTANN_SKILLS) {
      expect(skill.id).toMatch(/^[a-z0-9-]+$/);
      expect(skill.file).toMatch(/^(\.wotann\/skills|skills)\/.+\.md$/);
      expect(skill.description.length).toBeGreaterThan(20);
      expect(skill.triggers.length).toBeGreaterThanOrEqual(3);
      expect(skill.category).toBeTruthy();
    }
  });

  it("skill ids are unique", () => {
    const ids = WOTANN_SKILLS.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("skill file paths are unique", () => {
    const files = WOTANN_SKILLS.map((s) => s.file);
    expect(new Set(files).size).toBe(files.length);
  });

  it("ships the complete scientific-agent-skills import with stable aliases", () => {
    const scientificFiles = WOTANN_SKILLS.filter((skill) =>
      skill.file.startsWith("skills/scientific/"),
    );
    expect(scientificFiles.length).toBe(
      SCIENTIFIC_AGENT_SKILLS.length + MANUAL_SCIENTIFIC_ALIAS_COUNT,
    );
    expect(SCIENTIFIC_AGENT_SKILLS.length).toBeGreaterThanOrEqual(128);
  });

  // 2026-05-23: re-enabled. Imported 139 SKILL.md files from
  // K-Dense-AI/scientific-agent-skills (MIT) into skills/scientific/.
  // All 128 entries in SCIENTIFIC_AGENT_SKILLS now have backing files.
  // scan_skills.py + scan_pr_skills.py + pyproject.toml are present
  // for the upstream regen workflow.
  it("keeps imported scientific registry entries backed by SKILL.md files", () => {
    for (const skill of SCIENTIFIC_AGENT_SKILLS) {
      const absolute = resolve(PROJECT_ROOT, skill.file);
      expect(existsSync(absolute), `missing ${skill.file}`).toBe(true);
      const content = readFileSync(absolute, "utf-8");
      const nameMatch = content.match(/^name:\s*["']?([^"'\s]+)["']?/m);
      expect(nameMatch?.[1]).toBe(skill.id);
    }
    expect(existsSync(resolve(SCIENTIFIC_SKILLS_ROOT, "scan_skills.py"))).toBe(true);
    expect(existsSync(resolve(SCIENTIFIC_SKILLS_ROOT, "scan_pr_skills.py"))).toBe(true);
    expect(existsSync(resolve(SCIENTIFIC_SKILLS_ROOT, "pyproject.toml"))).toBe(true);
  });

  // The two tests below read from `.wotann/skills/` which is gitignored
  // (it's populated by `wotann init` in user environments, not committed
  // to source). When CI checks out a clean repo, the directory doesn't
  // exist and the tests fail with ENOENT. Skip both when the canonical
  // first skill file is missing — the registry shape is still tested by
  // the "every skill has the required fields" assertion above.
  const FIRST_SKILL_PATH = resolve(PROJECT_ROOT, WOTANN_SKILLS[0]!.file);
  const SKILL_FILES_AVAILABLE = existsSync(FIRST_SKILL_PATH);

  it.skipIf(!SKILL_FILES_AVAILABLE)(
    "every referenced SKILL file exists on disk",
    () => {
      for (const skill of WOTANN_SKILLS) {
        const absolute = resolve(PROJECT_ROOT, skill.file);
        expect(existsSync(absolute), `missing ${skill.file}`).toBe(true);
      }
    },
  );

  it.skipIf(!SKILL_FILES_AVAILABLE)(
    "every SKILL file has a YAML frontmatter with matching name",
    () => {
      for (const skill of WOTANN_SKILLS) {
        const absolute = resolve(PROJECT_ROOT, skill.file);
        const content = readFileSync(absolute, "utf-8");
        expect(/^---\r?\n/.test(content), `no frontmatter in ${skill.file}`).toBe(true);
        // Match optional surrounding double or single quotes — some
        // imported SKILL.md files (mattpocock, openai/.curated) use
        // YAML quoted-string form, others use the bare-token form.
        // Both are valid YAML; the test should accept either.
        const nameMatch = content.match(/^name:\s*["']?([^"'\s]+)["']?/m);
        expect(nameMatch?.[1]).toBe(skill.id);
      }
    },
  );
});

describe("findSkillById", () => {
  it("returns the matching skill", () => {
    const skill = findSkillById("debug-systematic");
    expect(skill?.category).toBe("debugging");
  });

  it("returns null for unknown ids instead of throwing", () => {
    expect(findSkillById("nonexistent-skill")).toBeNull();
    expect(findSkillById("")).toBeNull();
  });
});

describe("skillsByCategory", () => {
  it("returns all skills in the given category", () => {
    const quality = skillsByCategory("quality");
    const ids = quality.map((s) => s.id).sort();
    // The original Tier 12 batch D shipped two quality skills; later ports
    // (skill catalog port) appended more. Assert that the originals are
    // still present and that every returned entry is in fact `quality`.
    expect(ids).toContain("code-review");
    expect(ids).toContain("refactor-safe");
    for (const s of quality) {
      expect(s.category).toBe("quality");
    }
  });

  it("returns an empty array for an empty category", () => {
    // Cast to satisfy the enum while testing a nonexistent value via
    // the runtime path.
    const result = skillsByCategory("unknown" as never);
    expect(result).toEqual([]);
  });
});

describe("matchSkillsByTrigger", () => {
  it("matches a clear debugging phrase", () => {
    const results = matchSkillsByTrigger("the test failing keeps coming back");
    expect(results[0]?.id).toBe("debug-systematic");
  });

  it("matches a review request", () => {
    const results = matchSkillsByTrigger("please review this pr");
    expect(results.map((r) => r.id)).toContain("code-review");
  });

  it("respects the limit argument", () => {
    const results = matchSkillsByTrigger("review the security audit and optimize", 2);
    expect(results.length).toBeLessThanOrEqual(2);
  });

  it("returns an empty array for empty input", () => {
    expect(matchSkillsByTrigger("")).toEqual([]);
    expect(matchSkillsByTrigger("foo bar baz", 0)).toEqual([]);
  });

  it("is case-insensitive", () => {
    const a = matchSkillsByTrigger("DEBUG");
    const b = matchSkillsByTrigger("debug");
    expect(a.map((s) => s.id)).toEqual(b.map((s) => s.id));
  });

  it("returns no matches for unrelated input", () => {
    const results = matchSkillsByTrigger("the quick brown fox");
    expect(results).toEqual([]);
  });
});

describe("listCategories", () => {
  it("returns all distinct categories in sorted order", () => {
    const cats = listCategories();
    expect(cats.length).toBeGreaterThan(0);
    const sorted = [...cats].sort();
    expect(cats).toEqual(sorted);
  });

  it("every category has at least one skill", () => {
    for (const cat of listCategories()) {
      expect(skillsByCategory(cat).length).toBeGreaterThan(0);
    }
  });
});
