/**
 * username-search — maigret-style username OSINT planner.
 *
 * STRICT SCOPE: this module produces a PLAN (list of public profile URLs
 * a defender or self-checker could visit) — it does NOT perform network
 * calls itself. The caller decides whether to probe, with what rate
 * limit, and from what IP.
 *
 * Why a planner? Three reasons:
 *   1. Side-effect-free testability — the data layer is deterministic.
 *   2. Rate-limit awareness — the plan carries a recommended delay.
 *   3. Auditability — the produced plan is the audit trail.
 *
 * NO PII harvesting. NO scraping. NO storage of results. The plan is
 * itself just a list of URLs derived from public profile templates.
 */
export interface SiteTemplate {
  readonly name: string;
  /** URL template — must contain literal `{username}` exactly once. */
  readonly urlTemplate: string;
  /** Recommended delay before requesting this site (ms) — defender hint. */
  readonly recommendedDelayMs: number;
}

/**
 * The 12 default site templates are well-known PUBLIC profile URLs.
 * Add new entries by name + template; do NOT add sites whose ToS
 * prohibits automated probing.
 */
export const DEFAULT_SITE_TEMPLATES: readonly SiteTemplate[] = [
  { name: "GitHub", urlTemplate: "https://github.com/{username}", recommendedDelayMs: 1500 },
  {
    name: "GitLab",
    urlTemplate: "https://gitlab.com/{username}",
    recommendedDelayMs: 1500,
  },
  {
    name: "Bitbucket",
    urlTemplate: "https://bitbucket.org/{username}",
    recommendedDelayMs: 1500,
  },
  { name: "X", urlTemplate: "https://x.com/{username}", recommendedDelayMs: 3000 },
  {
    name: "LinkedIn",
    urlTemplate: "https://www.linkedin.com/in/{username}",
    recommendedDelayMs: 5000,
  },
  {
    name: "HackerNews",
    urlTemplate: "https://news.ycombinator.com/user?id={username}",
    recommendedDelayMs: 2000,
  },
  {
    name: "Reddit",
    urlTemplate: "https://www.reddit.com/user/{username}",
    recommendedDelayMs: 3000,
  },
  {
    name: "Lobsters",
    urlTemplate: "https://lobste.rs/u/{username}",
    recommendedDelayMs: 2000,
  },
  {
    name: "DEV.to",
    urlTemplate: "https://dev.to/{username}",
    recommendedDelayMs: 2000,
  },
  {
    name: "Medium",
    urlTemplate: "https://medium.com/@{username}",
    recommendedDelayMs: 2000,
  },
  {
    name: "Mastodon",
    urlTemplate: "https://mastodon.social/@{username}",
    recommendedDelayMs: 2500,
  },
  {
    name: "StackOverflow",
    urlTemplate: "https://stackoverflow.com/users/{username}",
    recommendedDelayMs: 2500,
  },
];

export interface UsernameSearchPlan {
  readonly username: string;
  readonly sites: ReadonlyArray<{
    readonly name: string;
    readonly url: string;
    readonly recommendedDelayMs: number;
  }>;
  readonly dryRun: true;
  readonly advisories: readonly string[];
}

/** Validate username — letters, digits, dot, dash, underscore, 1..40 chars. */
function isValidUsername(u: string): boolean {
  return /^[A-Za-z0-9._-]{1,40}$/.test(u);
}

/**
 * Build the search plan from a username + optional template list.
 * Returns dryRun: true so callers cannot accidentally treat this as
 * having performed any probing.
 */
export function planUsernameSearch(
  username: string,
  templates: readonly SiteTemplate[] = DEFAULT_SITE_TEMPLATES,
): UsernameSearchPlan {
  if (!isValidUsername(username)) {
    throw new Error("username-search: invalid username (chars/length)");
  }

  const sites = templates.map((t) => ({
    name: t.name,
    url: t.urlTemplate.replace("{username}", encodeURIComponent(username)),
    recommendedDelayMs: t.recommendedDelayMs,
  }));

  const advisories: readonly string[] = [
    "Respect each site's robots.txt and Terms of Service.",
    "Use the recommendedDelayMs hints — do not parallel-blast.",
    "Do not aggregate results into a profile-of-the-person dossier.",
    "This planner does NOT perform any HTTP request itself.",
  ];

  return { username, sites, dryRun: true, advisories };
}

/** Total templates — stable test anchor. */
export const DEFAULT_TEMPLATE_COUNT: number = DEFAULT_SITE_TEMPLATES.length;
