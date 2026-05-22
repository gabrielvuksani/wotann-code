/**
 * Conventions prompt module -- injects project coding conventions
 * from .editorconfig, WOTANN.md / identity.md / soul.md (or CLAUDE.md
 * fallback), and
 * .wotann/rules/ into the system prompt.
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { PromptContext, PromptModuleEntry } from "../engine.js";

/**
 * Extract the "Architecture Rules" bullet list from a markdown file.
 * Returns up to 5 rules.
 */
function extractArchitectureRules(filePath: string): readonly string[] {
  if (!existsSync(filePath)) return [];
  try {
    const content = readFileSync(filePath, "utf-8").slice(0, 4000);
    const rulesMatch = content.match(/## Architecture Rules\n([\s\S]*?)(?=\n## |\n$)/);
    if (!rulesMatch?.[1]) return [];
    return rulesMatch[1]
      .split("\n")
      .filter((l) => l.startsWith("- "))
      .map((l) => l.replace(/^- /, ""))
      .slice(0, 5);
  } catch {
    return [];
  }
}

/**
 * Extract coding conventions from the project configuration files.
 * Returns a compact summary suitable for system prompt injection.
 *
 * Source priority: WOTANN.md → identity.md → soul.md → CLAUDE.md fallback.
 * Each file may contribute its own "## Architecture Rules" section. This
 * keeps the conventions module aligned with the engine/budget-estimator
 * personality triad loading path while avoiding duplicate rules.
 */
function extractConventions(workingDir: string): readonly string[] {
  const conventions: string[] = [];

  // .editorconfig
  const editorConfig = join(workingDir, ".editorconfig");
  if (existsSync(editorConfig)) {
    try {
      const content = readFileSync(editorConfig, "utf-8");
      const indentStyle = content.match(/indent_style\s*=\s*(\w+)/)?.[1];
      const indentSize = content.match(/indent_size\s*=\s*(\d+)/)?.[1];
      if (indentStyle)
        conventions.push(`Indent: ${indentStyle}${indentSize ? ` (${indentSize})` : ""}`);
    } catch {
      // Skip unreadable config
    }
  }

  // Full identity triad first, then CLAUDE.md as a cross-tool fallback.
  const seen = new Set<string>();
  for (const candidate of ["WOTANN.md", "identity.md", "soul.md", "CLAUDE.md"] as const) {
    const rules = extractArchitectureRules(join(workingDir, candidate));
    for (const rule of rules) {
      if (seen.has(rule)) continue;
      seen.add(rule);
      conventions.push(rule);
    }
  }

  return conventions;
}

export const conventionsModule: PromptModuleEntry = {
  name: "conventions",
  priority: 55,
  stable: true,
  build(ctx: PromptContext): readonly string[] {
    const lines: string[] = [];

    // User-provided conventions from context
    if (ctx.conventions && ctx.conventions.length > 0) {
      lines.push("## Project Conventions");
      for (const conv of ctx.conventions.slice(0, 10)) {
        lines.push(`- ${conv}`);
      }
    }

    // Auto-detected conventions from workspace
    const detected = extractConventions(ctx.workingDir);
    if (detected.length > 0 && lines.length === 0) {
      lines.push("## Project Conventions");
    }
    for (const conv of detected) {
      lines.push(`- ${conv}`);
    }

    return lines;
  },
};
