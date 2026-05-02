/**
 * `wotann ow dev-search <query>` — drives buildSiteRestrictedQuery
 * (Phind-style site-restricted query builder).
 *
 * Prints the resulting query string. Caller routes it to whatever search
 * backend they prefer; this module is pure data.
 */

import type { Command } from "commander";
import {
  buildSiteRestrictedQuery,
  validateDevGroundedConfig,
  DEFAULT_DEV_DOMAINS,
} from "../../intelligence/dev-grounded-search.js";

export function registerDevSearchWire(parent: Command): void {
  parent
    .command("dev-search <query>")
    .description("Build a Phind-style site-restricted query string for dev-friendly domains")
    .option("--domain <domain...>", "Override the curated default domain list")
    .option("--join <op>", "Operator joining site: clauses (OR | |)", "OR")
    .action((query: string, opts: { domain?: string[]; join?: string }) => {
      const domains: readonly string[] =
        Array.isArray(opts.domain) && opts.domain.length > 0 ? opts.domain : DEFAULT_DEV_DOMAINS;
      const joinWith: "OR" | "|" = opts.join === "|" ? "|" : "OR";
      const config = { domains, joinWith } as const;
      const warnings = validateDevGroundedConfig(config);
      const result = buildSiteRestrictedQuery(query, config);
      process.stdout.write(`${result}\n`);
      for (const w of warnings) {
        process.stderr.write(`warn: ${w}\n`);
      }
      process.exit(0);
    });
}
