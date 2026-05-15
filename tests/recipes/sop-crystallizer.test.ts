/**
 * Tests for src/recipes/sop-crystallizer.ts
 *
 * Strategy:
 *   - mkdtempSync fixtures so every test gets a clean skills dir.
 *   - Real on-disk reads so atomic-write + rename are end-to-end tested.
 *   - Frontmatter parsing via the existing `yaml` dep — the SOP file is
 *     a YAML-frontmatter Markdown, and we round-trip the YAML to assert
 *     the contract shape.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, readFileSync, existsSync, writeFileSync, readdirSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import {
  crystallizeSop,
  deriveSopSlug,
  renderSopMarkdown,
  type TrajectoryStep,
} from "../../src/recipes/sop-crystallizer.js";

// ── Fixtures ──────────────────────────────────────────────

let skillsDir: string;

beforeEach(() => {
  skillsDir = mkdtempSync(join(tmpdir(), "sop-crystallizer-"));
});

afterEach(() => {
  rmSync(skillsDir, { recursive: true, force: true });
});

function step(
  tool: string,
  args: Record<string, unknown>,
  outcome: "success" | "failure" = "success",
  resultSummary?: string,
): TrajectoryStep {
  return resultSummary !== undefined
    ? { tool, args, outcome, resultSummary }
    : { tool, args, outcome };
}

function fiveStepSuccess(): TrajectoryStep[] {
  return [
    step("read", { path: "src/foo.ts" }, "success", "200 LOC"),
    step("grep", { pattern: "TODO", path: "src" }, "success", "found 4 hits"),
    step("edit", { path: "src/foo.ts", marker: "TODO" }, "success"),
    step("bash", { cmd: "npm run typecheck" }, "success", "0 errors"),
    step("bash", { cmd: "npm test" }, "success", "all green"),
  ];
}

/**
 * Split a frontmatter-Markdown file into `{frontmatter, body}` and parse
 * the frontmatter as YAML. Mirrors how the recipe-loader / skill-discoverer
 * would consume the generated artifact.
 */
function splitFrontmatter(content: string): {
  frontmatter: Record<string, unknown>;
  body: string;
} {
  expect(content.startsWith("---\n")).toBe(true);
  const rest = content.slice(4);
  const closeIdx = rest.indexOf("\n---");
  expect(closeIdx).toBeGreaterThan(0);
  const yaml = rest.slice(0, closeIdx);
  const body = rest.slice(closeIdx + 4);
  const fm = parseYaml(yaml) as Record<string, unknown>;
  return { frontmatter: fm, body };
}

// ── deriveSopSlug ────────────────────────────────────────

describe("deriveSopSlug", () => {
  it("lowercases and replaces spaces with dashes (matrix row 1)", () => {
    expect(deriveSopSlug("Refactor For Tests")).toBe("refactor-for-tests");
  });

  it("collapses repeated separators", () => {
    expect(deriveSopSlug("foo___bar   baz")).toBe("foo-bar-baz");
  });

  it("trims leading and trailing separators", () => {
    expect(deriveSopSlug("---hello world---")).toBe("hello-world");
  });

  it("strips Latin diacritics via NFKD", () => {
    // café → cafe, naïve → naive
    expect(deriveSopSlug("Café — Naïve Approach")).toBe("cafe-naive-approach");
  });

  it("replaces unhandled unicode with dashes (CJK falls back to '-')", () => {
    // 你好 has no NFKD-ASCII decomposition; each char becomes "-",
    // then collapsed + trimmed → "world"
    expect(deriveSopSlug("你好 world")).toBe("world");
  });

  it("caps length at 64 characters", () => {
    const long = "a".repeat(120);
    expect(deriveSopSlug(long).length).toBe(64);
  });

  it("returns 'recipe' for empty input", () => {
    expect(deriveSopSlug("")).toBe("recipe");
    expect(deriveSopSlug("   ")).toBe("recipe");
    expect(deriveSopSlug("---")).toBe("recipe");
  });

  it("handles mixed case + symbols + numbers", () => {
    expect(deriveSopSlug("WOTANN-v9: Phase 12.4 Recipe!")).toBe("wotann-v9-phase-12-4-recipe");
  });
});

// ── renderSopMarkdown ────────────────────────────────────

describe("renderSopMarkdown — frontmatter contract", () => {
  it("emits the required frontmatter keys with correct types", () => {
    const md = renderSopMarkdown({
      trajectory: fiveStepSuccess(),
      taskSummary: "Refactor for tests",
      slug: "refactor-for-tests",
    });
    const { frontmatter, body } = splitFrontmatter(md);
    expect(frontmatter["name"]).toBe("refactor-for-tests");
    expect(frontmatter["source"]).toBe("sop-crystallizer");
    expect(typeof frontmatter["generated"]).toBe("string");
    // Generated must be a parseable ISO date.
    expect(Number.isNaN(Date.parse(frontmatter["generated"] as string))).toBe(false);
    expect(frontmatter["trajectory_steps"]).toBe(5);
    expect(frontmatter["success_rate"]).toBe(1);
    expect(body).toContain("# Refactor for tests");
    expect(body).toContain("## Procedure");
    expect(body).toContain("## When to use");
    expect(body).toContain("1. **read** with args");
    expect(body).toContain("5. **bash** with args");
  });

  it("reports success rate < 1 accurately for mixed trajectories", () => {
    const traj: TrajectoryStep[] = [
      step("a", {}, "success"),
      step("b", {}, "failure"),
      step("c", {}, "success"),
      step("d", {}, "success"),
    ];
    const md = renderSopMarkdown({ trajectory: traj, taskSummary: "mixed", slug: "mixed" });
    const { frontmatter } = splitFrontmatter(md);
    expect(frontmatter["success_rate"]).toBe(0.75);
    expect(frontmatter["trajectory_steps"]).toBe(4);
  });

  it("serialises nested object args stably (keys sorted)", () => {
    const traj: TrajectoryStep[] = [
      step("call", { zeta: 1, alpha: 2, beta: { y: 1, x: 2 } }, "success"),
      step("call", { alpha: 2, zeta: 1, beta: { y: 1, x: 2 } }, "success"),
      step("call", {}, "success"),
    ];
    const md = renderSopMarkdown({ trajectory: traj, taskSummary: "args", slug: "args" });
    // Both step lines must render identically (top-level keys sorted).
    const lines = md.split("\n").filter((l) => l.startsWith("1. ") || l.startsWith("2. "));
    expect(lines).toHaveLength(2);
    // Strip the leading number to compare the rest.
    expect(lines[0]?.slice(3)).toBe(lines[1]?.slice(3));
    // And the args must contain the sorted top-level keys.
    expect(lines[0]).toContain(`"alpha":2,"beta":`);
    expect(lines[0]).toContain(`"zeta":1`);
  });
});

// ── crystallizeSop — happy path ─────────────────────────

describe("crystallizeSop — happy path", () => {
  it("writes a markdown file for a 5-step success trajectory", async () => {
    const r = await crystallizeSop({
      trajectory: fiveStepSuccess(),
      taskSummary: "Refactor file for testability",
      skillsDir,
    });
    expect(r.ok).toBe(true);
    expect(r.skipped).toBeFalsy();
    expect(r.slug).toBe("refactor-file-for-testability");
    expect(r.filePath).toBe(join(skillsDir, "refactor-file-for-testability.md"));
    expect(existsSync(r.filePath!)).toBe(true);
    const content = readFileSync(r.filePath!, "utf8");
    const { frontmatter, body } = splitFrontmatter(content);
    expect(frontmatter["name"]).toBe("refactor-file-for-testability");
    expect(frontmatter["trajectory_steps"]).toBe(5);
    expect(frontmatter["success_rate"]).toBe(1);
    expect(body).toContain("# Refactor file for testability");
    expect(body).toContain("When task matches: Refactor file for testability");
  });

  it("creates skillsDir if it does not exist (ensureDir behavior)", async () => {
    const nested = join(skillsDir, "deep", "nested", "skills");
    expect(existsSync(nested)).toBe(false);
    const r = await crystallizeSop({
      trajectory: fiveStepSuccess(),
      taskSummary: "Deep dir test",
      skillsDir: nested,
    });
    expect(r.ok).toBe(true);
    expect(r.filePath).toBeDefined();
    expect(existsSync(r.filePath!)).toBe(true);
  });

  it("respects an explicit slugOverride", async () => {
    const r = await crystallizeSop({
      trajectory: fiveStepSuccess(),
      taskSummary: "Some pretty title",
      skillsDir,
      slugOverride: "my-custom-slug",
    });
    expect(r.ok).toBe(true);
    expect(r.slug).toBe("my-custom-slug");
    expect(r.filePath).toBe(join(skillsDir, "my-custom-slug.md"));
  });

  it("sanitises slugOverride through the same slug rules", async () => {
    const r = await crystallizeSop({
      trajectory: fiveStepSuccess(),
      taskSummary: "summary",
      skillsDir,
      slugOverride: "  HAS UPPER & symbols!! ",
    });
    expect(r.ok).toBe(true);
    expect(r.slug).toBe("has-upper-symbols");
  });
});

// ── crystallizeSop — threshold gating ───────────────────

describe("crystallizeSop — threshold gating", () => {
  it("skips when trajectory has fewer than minSteps (default 3)", async () => {
    const traj = fiveStepSuccess().slice(0, 2);
    const r = await crystallizeSop({
      trajectory: traj,
      taskSummary: "short trajectory",
      skillsDir,
    });
    expect(r.ok).toBe(true);
    expect(r.skipped).toBe(true);
    expect(r.reason).toMatch(/below minSteps threshold \(2 < 3\)/);
    expect(r.filePath).toBeUndefined();
    expect(readdirSync(skillsDir)).toHaveLength(0);
  });

  it("skips on low success rate (3 of 5 fail)", async () => {
    const traj: TrajectoryStep[] = [
      step("a", {}, "failure"),
      step("b", {}, "failure"),
      step("c", {}, "failure"),
      step("d", {}, "success"),
      step("e", {}, "success"),
    ];
    const r = await crystallizeSop({
      trajectory: traj,
      taskSummary: "mostly failed",
      skillsDir,
    });
    expect(r.ok).toBe(true);
    expect(r.skipped).toBe(true);
    expect(r.reason).toMatch(/below minSuccessRate threshold \(0\.40 < 0\.80\)/);
  });

  it("skips empty trajectory with a distinct reason", async () => {
    const r = await crystallizeSop({
      trajectory: [],
      taskSummary: "nothing happened",
      skillsDir,
    });
    expect(r.ok).toBe(true);
    expect(r.skipped).toBe(true);
    expect(r.reason).toBe("empty trajectory");
  });

  it("honours custom thresholds (relaxed minSteps lets 2-step trajectories through)", async () => {
    const traj = fiveStepSuccess().slice(0, 2);
    const r = await crystallizeSop({
      trajectory: traj,
      taskSummary: "two step",
      skillsDir,
      threshold: { minSteps: 2, minSuccessRate: 0.5 },
    });
    expect(r.ok).toBe(true);
    expect(r.skipped).toBeFalsy();
    expect(existsSync(r.filePath!)).toBe(true);
  });

  it("rejects invalid taskSummary with ok:false (not skipped)", async () => {
    const r = await crystallizeSop({
      trajectory: fiveStepSuccess(),
      taskSummary: "   ",
      skillsDir,
    });
    expect(r.ok).toBe(false);
    expect(r.skipped).toBeFalsy();
    expect(r.reason).toMatch(/taskSummary must be a non-empty string/);
  });
});

// ── crystallizeSop — versioned collisions ───────────────

describe("crystallizeSop — versioned collisions", () => {
  it("writes <slug>-v2.md when <slug>.md exists, then <slug>-v3.md", async () => {
    // First write — primary path.
    const r1 = await crystallizeSop({
      trajectory: fiveStepSuccess(),
      taskSummary: "Idempotent test",
      skillsDir,
    });
    expect(r1.ok).toBe(true);
    expect(r1.slug).toBe("idempotent-test");
    expect(r1.filePath).toBe(join(skillsDir, "idempotent-test.md"));

    // Second write — same trajectory, same summary → v2.
    const r2 = await crystallizeSop({
      trajectory: fiveStepSuccess(),
      taskSummary: "Idempotent test",
      skillsDir,
    });
    expect(r2.ok).toBe(true);
    expect(r2.slug).toBe("idempotent-test-v2");
    expect(r2.filePath).toBe(join(skillsDir, "idempotent-test-v2.md"));
    expect(existsSync(r2.filePath!)).toBe(true);

    // Third write — v3.
    const r3 = await crystallizeSop({
      trajectory: fiveStepSuccess(),
      taskSummary: "Idempotent test",
      skillsDir,
    });
    expect(r3.ok).toBe(true);
    expect(r3.slug).toBe("idempotent-test-v3");
    expect(r3.filePath).toBe(join(skillsDir, "idempotent-test-v3.md"));

    // The frontmatter `name` must match the actual filename for skill
    // discovery to resolve correctly.
    const v3 = readFileSync(r3.filePath!, "utf8");
    const { frontmatter } = splitFrontmatter(v3);
    expect(frontmatter["name"]).toBe("idempotent-test-v3");

    // Original file must remain untouched.
    expect(existsSync(join(skillsDir, "idempotent-test.md"))).toBe(true);
  });
});

// ── crystallizeSop — atomic-write guarantee ─────────────

describe("crystallizeSop — atomic write", () => {
  it("does not corrupt an existing target if a stale temp file is present", async () => {
    // Pre-place a "target" file with known content. Then write the new
    // crystallized file under a NEW slug so atomic-write goes to the
    // primary path. The original file must survive unchanged.
    const sentinel = join(skillsDir, "unrelated.md");
    writeFileSync(sentinel, "ORIGINAL CONTENT — must not be touched\n", "utf8");
    const before = readFileSync(sentinel, "utf8");

    // Stale temp from a prior interrupted writer (atomic-write should
    // still succeed by writing to a NEW temp name with random suffix).
    const staleTmp = join(skillsDir, "unrelated.md.tmp.99999.0.deadbeef");
    writeFileSync(staleTmp, "STALE", "utf8");

    const r = await crystallizeSop({
      trajectory: fiveStepSuccess(),
      taskSummary: "Atomic write",
      skillsDir,
    });
    expect(r.ok).toBe(true);
    expect(existsSync(r.filePath!)).toBe(true);

    // Sentinel preserved.
    const after = readFileSync(sentinel, "utf8");
    expect(after).toBe(before);
  });

  it("returns ok:false with a reason when target dir cannot be created (existing file blocks path)", async () => {
    // Block ensureDir by putting a file where the dir would go.
    const blocker = join(skillsDir, "blocked");
    writeFileSync(blocker, "i am a file, not a dir\n", "utf8");

    const r = await crystallizeSop({
      trajectory: fiveStepSuccess(),
      taskSummary: "blocked dir",
      skillsDir: join(blocker, "skills"),
    });
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/write failed/);
  });
});

// ── crystallizeSop — arg serialisation ──────────────────

describe("crystallizeSop — arg serialisation", () => {
  it("serialises nested objects and arrays inside step args", async () => {
    const traj: TrajectoryStep[] = [
      step(
        "complex_call",
        {
          obj: { nested: { deep: true } },
          list: [1, 2, 3],
          str: "hello",
          num: 42,
        },
        "success",
        "ok",
      ),
      step("call2", { x: 1 }, "success"),
      step("call3", { y: 2 }, "success"),
    ];
    const r = await crystallizeSop({
      trajectory: traj,
      taskSummary: "nested args",
      skillsDir,
    });
    expect(r.ok).toBe(true);
    const content = readFileSync(r.filePath!, "utf8");
    expect(content).toContain("**complex_call** with args");
    expect(content).toContain('"obj":{"nested":{"deep":true}}');
    expect(content).toContain('"list":[1,2,3]');
    expect(content).toContain('"num":42');
    expect(content).toContain('"str":"hello"');
  });
});

// ── deriveSopSlug edge case: long phrase + truncation safety ────

describe("deriveSopSlug — truncation safety", () => {
  it("does not leave a trailing dash after a 64-char truncation", async () => {
    // Build a phrase that would put a dash at position 63 (zero-indexed).
    const phrase = `${"x".repeat(63)} y`;
    const slug = deriveSopSlug(phrase);
    expect(slug.length).toBeLessThanOrEqual(64);
    expect(slug.endsWith("-")).toBe(false);
  });
});

// ── skillsDir pre-existing ────────────────────────────────

describe("crystallizeSop — uses an existing skillsDir", () => {
  it("writes into a pre-existing directory without recreating it", async () => {
    // Pre-existing skillsDir (the beforeEach already created one, but be
    // explicit: ensure the dir exists with at least one unrelated file).
    await mkdir(skillsDir, { recursive: true });
    writeFileSync(join(skillsDir, "other.md"), "unrelated\n", "utf8");

    const r = await crystallizeSop({
      trajectory: fiveStepSuccess(),
      taskSummary: "Pre-existing dir",
      skillsDir,
    });
    expect(r.ok).toBe(true);
    expect(existsSync(r.filePath!)).toBe(true);
    expect(existsSync(join(skillsDir, "other.md"))).toBe(true);
  });
});
