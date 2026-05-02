/**
 * dev-grounded-search — Phind-style code-grounded site-restricted search.
 *
 * Phind's defining trick is restricting general web search to a curated
 * set of dev-friendly domains so the snippets returned are weighted
 * toward StackOverflow, GitHub, MDN, and dev.to. WOTANN's flavour is a
 * pure query-builder: takes a raw query and returns a string suitable
 * for any search backend that supports the `site:` operator (Google,
 * Bing, Brave, DuckDuckGo all do).
 *
 * Pure module: no IO, no env reads, no fetch. The caller wires the
 * returned query string into whatever backend they prefer.
 */

// ── Public types ────────────────────────────────────────────

export interface DevGroundedConfig {
  readonly domains: readonly string[];
  /** Operator joining the per-domain `site:` clauses. Default 'OR'. */
  readonly joinWith?: "OR" | "|";
}

// ── Curated default domain bank ─────────────────────────────

/**
 * The bundled curated list. Selected to match Phind's emphasis on
 * developer-authored content with low SEO-spam noise.
 */
const DEFAULT_DOMAINS: readonly string[] = Object.freeze([
  "github.com",
  "stackoverflow.com",
  "developer.mozilla.org",
  "dev.to",
  "news.ycombinator.com",
  "lobste.rs",
  "rust-lang.org",
  "go.dev",
  "docs.python.org",
  "nodejs.org",
  "typescriptlang.org",
  "vercel.com",
  "blog.cloudflare.com",
]);

export const DEFAULT_DEV_DOMAINS: readonly string[] = DEFAULT_DOMAINS;

// ── Pure query builder ─────────────────────────────────────

function quoteIfNeeded(query: string): string {
  // If the caller already supplied quotes, leave them. Otherwise wrap
  // the raw query so multi-word terms travel together.
  const trimmed = query.trim();
  if (trimmed.length === 0) return "";
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) return trimmed;
  // Single-word queries don't need quoting.
  if (!/\s/.test(trimmed)) return trimmed;
  return `"${trimmed}"`;
}

/**
 * Build a site-restricted query string. Result has the shape
 *   "<query>" (site:a OR site:b OR site:c)
 * with the join operator and domains controlled by `config`. An empty
 * domains list returns the bare quoted query — graceful fallback.
 */
export function buildSiteRestrictedQuery(
  query: string,
  config: DevGroundedConfig = { domains: DEFAULT_DOMAINS },
): string {
  const q = quoteIfNeeded(query);
  if (config.domains.length === 0) return q;

  const join = config.joinWith ?? "OR";
  const sites = config.domains.map((d) => `site:${d}`).join(` ${join} `);
  return q.length > 0 ? `${q} (${sites})` : `(${sites})`;
}

/**
 * Validate a config: empty domains, malformed domains, and duplicates
 * are reported as a list of human-readable warnings. Pure function —
 * nothing side-effecting, just a typed audit.
 */
export function validateDevGroundedConfig(config: DevGroundedConfig): readonly string[] {
  const warnings: string[] = [];
  if (config.domains.length === 0) {
    warnings.push("config.domains is empty — query will not be site-restricted");
  }
  const seen = new Set<string>();
  for (const d of config.domains) {
    if (!/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(d)) {
      warnings.push(`malformed domain: ${d}`);
    }
    if (seen.has(d)) warnings.push(`duplicate domain: ${d}`);
    seen.add(d);
  }
  return Object.freeze(warnings);
}
