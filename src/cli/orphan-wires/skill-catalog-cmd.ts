/**
 * `wotann ow catalog ...` — drives src/intelligence/skill-catalog-index.ts.
 *
 * The catalog enumerates 3rd-party skill/prompt/agent libraries that
 * pair well with WOTANN. The runtime consumer is the bundled skill at
 * `skills/compare-providers.md`, which instructs the model to call
 * `searchCatalog("eval")` to discover relevant external repos.
 *
 * Round 63 wire: closes the asymmetry between this catalog (was orphan)
 * and src/intelligence/prompt-corpus.ts (was already wired via
 * prompt-corpus-cmd.ts). Same pattern, same intelligence/ namespace,
 * complementary data shape (external GitHub catalog vs WOTANN's own
 * bundled-skill registry).
 *
 * Subcommands:
 *   - list                — every entry (with --category filter, --json)
 *   - search <query>      — fuzzy text search via searchCatalog
 *   - category <cat>      — entries in a specific category
 */

import type { Command } from "commander";
import {
  SKILL_CATALOG,
  SKILL_CATALOG_COUNT,
  searchCatalog,
  catalogByCategory,
  listCatalogCategories,
  type CatalogCategory,
  type CatalogEntry,
} from "../../intelligence/skill-catalog-index.js";

function emitJson(entries: readonly CatalogEntry[]): void {
  process.stdout.write(`${JSON.stringify(entries, null, 2)}\n`);
}

function emitHuman(entries: readonly CatalogEntry[], header: string): void {
  process.stdout.write(`${header}\n\n`);
  if (entries.length === 0) {
    process.stdout.write("  (no matches)\n");
    return;
  }
  for (const e of entries) {
    const sizeNote = e.itemCountApprox === null ? "?" : `~${e.itemCountApprox}`;
    process.stdout.write(`  [${e.category}] ${e.repo} (${sizeNote} items)\n`);
    process.stdout.write(`    ${e.description}\n`);
    process.stdout.write(`    -> ${e.url}\n\n`);
  }
}

export function registerSkillCatalogWire(parent: Command): void {
  const cmd = parent
    .command("catalog")
    .description("Browse the curated 3rd-party skill/prompt/agent library catalog");

  cmd
    .command("list")
    .description("List every entry in the skill catalog")
    .option("--json", "Emit as JSON", false)
    .option("--category <cat>", "Filter by category")
    .action((opts: { json?: boolean; category?: string }) => {
      const entries = opts.category
        ? catalogByCategory(opts.category as CatalogCategory)
        : SKILL_CATALOG;
      if (opts.json) {
        emitJson(entries);
        process.exit(0);
      }
      const categoryNote = opts.category ? ` (category=${opts.category})` : "";
      emitHuman(entries, `Skill catalog (${entries.length}/${SKILL_CATALOG_COUNT})${categoryNote}`);
      process.exit(0);
    });

  cmd
    .command("search <query>")
    .description("Fuzzy-search the catalog by description / repo name")
    .option("--limit <n>", "Max results", "5")
    .option("--json", "Emit as JSON", false)
    .action((query: string, opts: { limit?: string; json?: boolean }) => {
      const limit = Number.parseInt(opts.limit ?? "5", 10);
      const safeLimit = Number.isFinite(limit) && limit > 0 ? limit : 5;
      const results = searchCatalog(query, safeLimit);
      if (opts.json) {
        emitJson(results);
        process.exit(0);
      }
      emitHuman(results, `Skill catalog matches for "${query}" (limit=${safeLimit})`);
      process.exit(0);
    });

  cmd
    .command("categories")
    .description("List all distinct categories in the catalog")
    .option("--json", "Emit as JSON", false)
    .action((opts: { json?: boolean }) => {
      const cats = listCatalogCategories();
      if (opts.json) {
        process.stdout.write(`${JSON.stringify(cats, null, 2)}\n`);
        process.exit(0);
      }
      process.stdout.write(`Skill catalog categories (${cats.length})\n\n`);
      for (const c of cats) {
        const count = catalogByCategory(c).length;
        process.stdout.write(`  ${c} (${count} entries)\n`);
      }
      process.exit(0);
    });
}
