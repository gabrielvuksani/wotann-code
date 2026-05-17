#!/usr/bin/env node
/**
 * generate-readme-numbers.mjs — single source of truth for README's
 * "By the Numbers" table (issue #123).
 *
 * The audit found three genuinely-stale figures in README.md:
 *   - claimed 2 168 TypeScript files (1 178 src · 990 tests) — wrong
 *   - claimed 43 PIPELINE layers — wrong (the in-code test asserts 41)
 *   - claimed "101 markdown skills … 142 total" in Project Structure —
 *     internally inconsistent with the "308" By-the-Numbers figure
 *
 * The provider count (25) is NOT touched here — it was independently
 * verified authoritative against `PROVIDER_DEFAULTS` and is out of
 * scope for this script.
 *
 * USAGE
 *   node scripts/generate-readme-numbers.mjs            # rewrite README
 *   node scripts/generate-readme-numbers.mjs --check    # exit 1 if stale
 *   node scripts/generate-readme-numbers.mjs --print    # print metrics
 *
 * COUNTING METHOD (documented so the numbers are auditable)
 *   - tsSrc        : every *.ts under src/ (recursive). Mirrors
 *                    `find src -name '*.ts' | wc -l`.
 *   - tsTests      : every *.test.ts AND *.test.tsx under tests/
 *                    (recursive). Mirrors `find tests -name '*.test.ts*'`.
 *   - tsTotal      : tsSrc + tsTests (the headline "Source" figure).
 *   - pipelineLayers: the number of top-level elements in the
 *                    `const PIPELINE: readonly Middleware[] = [ ... ]`
 *                    array in src/middleware/pipeline.ts. Comments are
 *                    stripped first (a multi-line `//` block inside one
 *                    factory's args would otherwise split an element).
 *                    Cross-checked against the assertion
 *                    `expect(names).toHaveLength(N)` in
 *                    tests/unit/middleware.test.ts — the script throws
 *                    if the two disagree.
 *   - skillsFlat   : *.md directly in skills/ (maxdepth 1) — the curated,
 *                    individually-authored skills. This is the figure
 *                    README's prose should cite.
 *   - skillsAll    : *.md under skills/ recursively — includes the
 *                    vendored import sub-directories (anthropic-imports,
 *                    wotann-imports, scientific, …).
 *   - builtIn      : entries in BUILT_IN_SKILLS in src/skills/loader.ts
 *                    (the always-available, code-embedded guards).
 *
 * No network, no mutation of anything except README.md (and only on the
 * default path — `--check` / `--print` are read-only).
 */

import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { join, dirname, extname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
const README = join(ROOT, "README.md");

// ── File-walk helpers ───────────────────────────────────────

/** Recursively collect files under `dir` matching `pred(absPath)`. */
function walk(dir, pred) {
  let out = [];
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      out = out.concat(walk(p, pred));
    } else if (e.isFile() && pred(p)) {
      out.push(p);
    }
  }
  return out;
}

/** Files matching `pred` directly inside `dir` (non-recursive). */
function listFlat(dir, pred) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((e) => e.isFile() && pred(join(dir, e.name)))
    .map((e) => join(dir, e.name));
}

const isTs = (p) => extname(p) === ".ts";
const isTestTs = (p) => /\.test\.tsx?$/.test(p);
const isMd = (p) => extname(p) === ".md";

// ── PIPELINE layer count ────────────────────────────────────

function countPipelineLayers() {
  const src = readFileSync(join(ROOT, "src/middleware/pipeline.ts"), "utf8");
  const m = src.match(/const PIPELINE: readonly Middleware\[\] = \[([\s\S]*?)\n\];/);
  if (!m) {
    throw new Error("Could not locate the PIPELINE array in src/middleware/pipeline.ts");
  }
  let body = m[1];
  // Strip block + line comments BEFORE splitting — a multi-line `//`
  // comment inside a factory's argument list would otherwise be
  // mis-counted as separate elements.
  body = body.replace(/\/\*[\s\S]*?\*\//g, "");
  body = body.replace(/\/\/[^\n]*/g, "");
  let depth = 0;
  let seg = "";
  const segs = [];
  for (const c of body) {
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") depth--;
    if (c === "," && depth === 0) {
      segs.push(seg);
      seg = "";
    } else {
      seg += c;
    }
  }
  if (seg.trim()) segs.push(seg);
  const count = segs.map((s) => s.trim()).filter((s) => s.length > 0).length;

  // Cross-check against the in-repo test so the README can never drift
  // from the assertion that gates CI.
  const test = readFileSync(join(ROOT, "tests/unit/middleware.test.ts"), "utf8");
  const tm = test.match(/expect\(names\)\.toHaveLength\((\d+)\)/);
  if (tm) {
    const asserted = Number(tm[1]);
    if (asserted !== count) {
      throw new Error(
        `PIPELINE element count (${count}) disagrees with the ` +
          `toHaveLength(${asserted}) assertion in ` +
          `tests/unit/middleware.test.ts. Reconcile the two before ` +
          `regenerating README numbers.`,
      );
    }
  }
  return count;
}

// ── BUILT_IN_SKILLS count ───────────────────────────────────

function countBuiltInSkills() {
  const src = readFileSync(join(ROOT, "src/skills/loader.ts"), "utf8");
  const m = src.match(/const BUILT_IN_SKILLS: readonly SkillMetadata\[\] = \[([\s\S]*?)\n\];/);
  if (!m) {
    throw new Error("Could not locate BUILT_IN_SKILLS in src/skills/loader.ts");
  }
  // Each entry is an object literal whose first key is `name:` at a
  // 4-space indent. Counting those is robust to field reordering.
  return [...m[1].matchAll(/^\s{4}name:\s*"/gm)].length;
}

// ── Metric computation ──────────────────────────────────────

export function computeMetrics() {
  const tsSrc = walk(join(ROOT, "src"), isTs).length;
  const tsTests = walk(join(ROOT, "tests"), isTestTs).length;
  const skillsFlat = listFlat(join(ROOT, "skills"), isMd).length;
  const skillsAll = walk(join(ROOT, "skills"), isMd).length;
  const builtIn = countBuiltInSkills();
  const pipelineLayers = countPipelineLayers();

  return {
    tsSrc,
    tsTests,
    tsTotal: tsSrc + tsTests,
    pipelineLayers,
    skillsFlat,
    skillsAll,
    skillsImported: skillsAll - skillsFlat,
    builtIn,
  };
}

// ── Rendered README fragments ───────────────────────────────

/**
 * The three lines this script owns. Keyed by a stable line-prefix
 * regex so the rest of each table row (provider count, channel count,
 * etc.) is never touched.
 */
function renderReplacements(mx) {
  return [
    {
      // "By the Numbers" → Source row
      find: /^\| \*\*Source\*\* \|.*\|$/m,
      to:
        `| **Source** | ${mx.tsTotal.toLocaleString("en-US")} TypeScript files ` +
        `(${mx.tsSrc.toLocaleString("en-US")} \`src\` · ` +
        `${mx.tsTests.toLocaleString("en-US")} \`tests\`) |`,
    },
    {
      // "By the Numbers" → Middleware row
      find: /^\| \*\*Middleware\*\* \|.*\|$/m,
      to: `| **Middleware** | ${mx.pipelineLayers} PIPELINE layers (in \`src/middleware/pipeline.ts\`) |`,
    },
    {
      // "By the Numbers" → Skills row
      find: /^\| \*\*Skills\*\* \|.*\|$/m,
      to:
        `| **Skills** | ${mx.skillsFlat} curated markdown skills in \`skills/\` ` +
        `(+${mx.skillsImported} vendored imports; ${mx.builtIn} \`BUILT_IN\` ` +
        `code-embedded guards) |`,
    },
    {
      // Project Structure → skills/ tree line
      find: /^skills\/ {15}.*$/m,
      to:
        `skills/               ${mx.skillsFlat} curated markdown skills ` +
        `(progressive disclosure; +${mx.skillsImported} vendored imports, ` +
        `${mx.builtIn} BUILT_IN)`,
    },
  ];
}

// ── CLI ─────────────────────────────────────────────────────

function main() {
  const args = new Set(process.argv.slice(2));
  const mx = computeMetrics();

  if (args.has("--print")) {
    process.stdout.write(JSON.stringify(mx, null, 2) + "\n");
    return;
  }

  const before = readFileSync(README, "utf8");
  let after = before;
  const missing = [];
  for (const { find, to } of renderReplacements(mx)) {
    if (!find.test(after)) {
      missing.push(find.toString());
      continue;
    }
    after = after.replace(find, to.replace(/\$/g, "$$$$"));
  }

  if (missing.length > 0) {
    process.stderr.write(
      "ERROR: expected README anchors not found:\n" +
        missing.map((m) => "  " + m).join("\n") +
        "\n",
    );
    process.exit(2);
  }

  if (args.has("--check")) {
    if (after !== before) {
      process.stderr.write(
        "README.md is STALE vs computed metrics. Run:\n" +
          "  node scripts/generate-readme-numbers.mjs\n\n" +
          "Computed: " +
          JSON.stringify(mx) +
          "\n",
      );
      process.exit(1);
    }
    process.stdout.write("README.md numbers are up to date.\n");
    return;
  }

  if (after === before) {
    process.stdout.write("README.md already up to date — no changes.\n");
    return;
  }
  writeFileSync(README, after);
  process.stdout.write(
    "README.md updated.\n" + JSON.stringify(mx, null, 2) + "\n",
  );
}

main();
