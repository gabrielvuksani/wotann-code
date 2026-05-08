/**
 * OSV malware check — supply-chain pre-flight for MCP server installs.
 *
 * Before persisting an MCP server config (`wotann mcp import`,
 * `wotann mcp add`, `wotann mcp import-mcpb`) we ask OSV.dev whether the
 * underlying package has any published malware (`MAL-…`) or critical CVE
 * advisories. This catches the two common supply-chain attacks:
 *
 *   1. **Typosquats** — a tutorial that says `@modelcontextprotocol/...`
 *      copied as `@modelcontextprotocl/...` (one missing `o`). OSV has
 *      MAL-records for many published typosquats.
 *   2. **Compromised packages** — legitimate package names whose latest
 *      version was hijacked (e.g. `event-stream`, `ua-parser-js` 2021).
 *
 * Goose's `osv-scanner` integration was the prior art (aaif-goose/goose
 * 2024-Q4). We hand-port the pattern here in TypeScript so it works on
 * the daemon side without a Go dependency.
 *
 * QUALITY BARS
 *   - QB#1 No vendor bias — npm + PyPI both supported, no special-casing
 *   - QB#3 Honest stub — network failures return `{error}`, never silently pass
 *   - QB#7 Per-call state — every check re-queries; no cache poisoning
 *   - QB#11 Real I/O test path — `WOTANN_OSV_OFFLINE=1` gates network in tests
 *
 * USAGE
 *
 *   import { checkServers, formatBlockReport } from "./security/osv-check.js";
 *
 *   const results = await checkServers(servers, { timeoutMs: 5000 });
 *   const blocked = Object.entries(results).filter(([, r]) => r.hasMalware);
 *   if (blocked.length > 0) {
 *     console.error(formatBlockReport(results));
 *     process.exit(1); // abort install
 *   }
 *
 * The OSV API is documented at https://google.github.io/osv.dev/api/.
 */

const OSV_QUERY_URL = "https://api.osv.dev/v1/query";

// ── Types ─────────────────────────────────────────────────────

export interface OsvVulnerability {
  readonly id: string;
  readonly summary?: string;
  readonly severity?: ReadonlyArray<{ readonly type: string; readonly score: string }>;
  readonly database_specific?: { readonly severity?: string };
  readonly aliases?: readonly string[];
}

export interface PackageRef {
  readonly ecosystem: "npm" | "PyPI";
  readonly name: string;
}

export type Severity = "none" | "low" | "medium" | "high" | "critical";

export interface OsvCheckResult {
  /** Package extracted from the server command (null if unsupported runner). */
  readonly packageRef: PackageRef | null;
  /** All advisories returned by OSV. Empty when there are none or when skipped/errored. */
  readonly vulnerabilities: readonly OsvVulnerability[];
  /** True when at least one MAL- record matches. */
  readonly hasMalware: boolean;
  /** Highest CVSS / db severity seen across all advisories. */
  readonly highestSeverity: Severity;
  /** Set when the check was skipped (e.g. unsupported runner, offline). */
  readonly skipped: { readonly reason: string } | null;
  /** Set when the network query failed. */
  readonly error: string | null;
}

export interface CheckOptions {
  /** Per-package timeout. Default 5000 ms. */
  readonly timeoutMs?: number;
  /** Optional fetch override for tests. */
  readonly fetchImpl?: typeof fetch;
}

interface MinimalServer {
  readonly command: string;
  readonly args: readonly string[];
}

// ── Package extraction ─────────────────────────────────────────

const NPM_RUNNERS = new Set(["npx", "bunx", "pnpx", "pnpm", "yarn"]);
const PIP_RUNNERS = new Set(["uvx", "pipx"]);
const PIP_INSTALL_RUNNER = "pip"; // followed by "install"

/**
 * Extract the package name + ecosystem from an MCP server's command/args.
 * Returns null when the runner is unrecognized (e.g. a local script,
 * `node ./server.js`, `bash -c …`, or a binary path).
 */
export function extractPackage(server: MinimalServer): PackageRef | null {
  const cmd = (server.command ?? "").trim().toLowerCase();
  const baseCmd = cmd.split("/").pop() ?? cmd; // /usr/local/bin/npx → npx
  const args = server.args ?? [];

  if (NPM_RUNNERS.has(baseCmd)) {
    return extractNpmPackage(args);
  }
  if (PIP_RUNNERS.has(baseCmd)) {
    return extractPipPackage(args, 0);
  }
  if (baseCmd === PIP_INSTALL_RUNNER) {
    if (args[0] === "install") {
      return extractPipPackage(args, 1);
    }
    return null;
  }
  return null;
}

function extractNpmPackage(args: readonly string[]): PackageRef | null {
  // Handle: npx -y @scope/pkg   |   npx --package=foo bar   |   npx --package foo bar
  for (let i = 0; i < args.length; i++) {
    const a = args[i] ?? "";
    if (a.startsWith("--package=")) {
      const name = a.slice("--package=".length);
      if (name) return { ecosystem: "npm", name: stripVersionSpec(name) };
    }
    if (a === "--package" && i + 1 < args.length) {
      const next = args[i + 1] ?? "";
      if (next) return { ecosystem: "npm", name: stripVersionSpec(next) };
    }
  }
  // First non-flag, non-script argument that looks like a package
  for (const a of args) {
    if (a.startsWith("-")) continue;
    if (looksLikeLocalScript(a)) continue;
    return { ecosystem: "npm", name: stripVersionSpec(a) };
  }
  return null;
}

function extractPipPackage(args: readonly string[], startAt: number): PackageRef | null {
  for (let i = startAt; i < args.length; i++) {
    const a = args[i] ?? "";
    if (a.startsWith("-")) continue;
    if (looksLikeLocalScript(a)) continue;
    return { ecosystem: "PyPI", name: stripVersionSpec(a) };
  }
  return null;
}

/**
 * Strip an optional version specifier from a package reference.
 *
 *   @scope/foo@1.2.3   → @scope/foo
 *   foo@^1.0.0         → foo
 *   foo==1.2.3         → foo
 *   foo>=1.0           → foo
 */
export function stripVersionSpec(spec: string): string {
  // npm scoped: @scope/name@version → keep through second @
  if (spec.startsWith("@")) {
    const sep = spec.indexOf("@", 1);
    return sep === -1 ? spec : spec.slice(0, sep);
  }
  // npm unscoped + python: stop at first version-spec character
  const m = spec.match(/^([A-Za-z0-9._-]+)/);
  return m && m[1] ? m[1] : spec;
}

function looksLikeLocalScript(arg: string): boolean {
  // ./foo.js   ../foo   /abs/path   foo.js   server.py   server.mjs
  if (arg.startsWith("./") || arg.startsWith("../") || arg.startsWith("/")) return true;
  return /\.(?:js|cjs|mjs|ts|tsx|py|sh|rb|exe)$/i.test(arg);
}

// ── Severity classification ────────────────────────────────────

/**
 * Map an OSV vulnerability to a normalized severity bucket. CVSS v3 base
 * score thresholds follow NVD's published bands (low <4, medium 4-6.9,
 * high 7-8.9, critical >=9). Falls back to `database_specific.severity`
 * when no CVSS vector is attached.
 */
export function classifySeverity(v: OsvVulnerability): Severity {
  // MAL- records always rank as critical even when no CVSS attached.
  if (v.id?.startsWith("MAL-")) return "critical";

  const dbSev = v.database_specific?.severity?.toUpperCase() ?? "";
  if (dbSev.includes("MALICIOUS")) return "critical";

  const cvssEntry = (v.severity ?? []).find((s) => s.type === "CVSS_V3" || s.type === "CVSS_V4");
  if (cvssEntry) {
    const score = parseCvssScore(cvssEntry.score);
    if (score === null) return mapDbSev(dbSev);
    if (score >= 9.0) return "critical";
    if (score >= 7.0) return "high";
    if (score >= 4.0) return "medium";
    if (score > 0) return "low";
  }
  return mapDbSev(dbSev);
}

function mapDbSev(s: string): Severity {
  if (s === "CRITICAL") return "critical";
  if (s === "HIGH") return "high";
  if (s === "MODERATE" || s === "MEDIUM") return "medium";
  if (s === "LOW") return "low";
  return "none";
}

function parseCvssScore(scoreOrVector: string): number | null {
  // OSV may publish `7.5` or full vector `CVSS:3.1/AV:N/...`. Pull a
  // base score if present; else null.
  const numeric = Number.parseFloat(scoreOrVector);
  if (Number.isFinite(numeric) && numeric >= 0 && numeric <= 10) return numeric;
  return null;
}

const SEV_RANK: Record<Severity, number> = {
  none: 0,
  low: 1,
  medium: 2,
  high: 3,
  critical: 4,
};

function maxSeverity(a: Severity, b: Severity): Severity {
  return SEV_RANK[a] >= SEV_RANK[b] ? a : b;
}

// ── Network query ──────────────────────────────────────────────

/**
 * POST a single OSV query. The OSV.dev v1/query endpoint is anonymous
 * and rate-limited generously enough for batch installs; we still cap
 * each call with a per-package timeout.
 */
async function queryOsv(
  pkg: PackageRef,
  opts: { timeoutMs: number; fetchImpl: typeof fetch },
): Promise<{ vulns: OsvVulnerability[] } | { error: string }> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), opts.timeoutMs);
  try {
    const res = await opts.fetchImpl(OSV_QUERY_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        package: { name: pkg.name, ecosystem: pkg.ecosystem },
      }),
      signal: ctrl.signal,
    });
    if (!res.ok) {
      return { error: `osv.dev HTTP ${res.status}` };
    }
    const body = (await res.json()) as { vulns?: OsvVulnerability[] };
    return { vulns: Array.isArray(body.vulns) ? body.vulns : [] };
  } catch (err) {
    return {
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    clearTimeout(t);
  }
}

// ── Public API ────────────────────────────────────────────────

const OFFLINE_REASON = "WOTANN_OSV_OFFLINE=1 — skipping malware check (unset to enable)";

const offlineSkip = (pkg: PackageRef | null): OsvCheckResult => ({
  packageRef: pkg,
  vulnerabilities: [],
  hasMalware: false,
  highestSeverity: "none",
  skipped: { reason: OFFLINE_REASON },
  error: null,
});

const unsupportedSkip = (server: MinimalServer): OsvCheckResult => ({
  packageRef: null,
  vulnerabilities: [],
  hasMalware: false,
  highestSeverity: "none",
  skipped: {
    reason: `command "${server.command}" is not a known package runner — pre-flight cannot extract a package name`,
  },
  error: null,
});

/**
 * Run the OSV pre-flight check against a single server.
 * Always returns a result — never throws — so callers can decide
 * which level of failure (block / warn / log) to apply.
 */
export async function checkServer(
  server: MinimalServer,
  opts: CheckOptions = {},
): Promise<OsvCheckResult> {
  if (process.env["WOTANN_OSV_OFFLINE"] === "1") {
    return offlineSkip(extractPackage(server));
  }
  const pkg = extractPackage(server);
  if (!pkg) return unsupportedSkip(server);

  const fetchImpl = opts.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== "function") {
    return {
      packageRef: pkg,
      vulnerabilities: [],
      hasMalware: false,
      highestSeverity: "none",
      skipped: null,
      error: "fetch is unavailable in this Node runtime — upgrade to Node >=18",
    };
  }

  const timeoutMs =
    typeof opts.timeoutMs === "number" && opts.timeoutMs > 0 ? opts.timeoutMs : 5_000;

  const reply = await queryOsv(pkg, { timeoutMs, fetchImpl });
  if ("error" in reply) {
    return {
      packageRef: pkg,
      vulnerabilities: [],
      hasMalware: false,
      highestSeverity: "none",
      skipped: null,
      error: reply.error,
    };
  }
  const vulns = reply.vulns;
  let highestSeverity: Severity = "none";
  let hasMalware = false;
  for (const v of vulns) {
    if (v.id?.startsWith("MAL-")) hasMalware = true;
    if (v.database_specific?.severity?.toUpperCase().includes("MALICIOUS")) {
      hasMalware = true;
    }
    highestSeverity = maxSeverity(highestSeverity, classifySeverity(v));
  }
  return {
    packageRef: pkg,
    vulnerabilities: vulns,
    hasMalware,
    highestSeverity,
    skipped: null,
    error: null,
  };
}

/**
 * Run the check against many servers. Each server is queried in
 * parallel; the per-package timeout prevents one slow lookup from
 * stalling the rest. Map keys are the server names supplied by caller.
 */
export async function checkServers(
  servers: ReadonlyArray<MinimalServer & { readonly name: string }>,
  opts: CheckOptions = {},
): Promise<Readonly<Record<string, OsvCheckResult>>> {
  const entries = await Promise.all(
    servers.map(async (s) => [s.name, await checkServer(s, opts)] as const),
  );
  const out: Record<string, OsvCheckResult> = {};
  for (const [name, result] of entries) {
    out[name] = result;
  }
  return Object.freeze(out);
}

// ── Reporting helpers ──────────────────────────────────────────

/**
 * Returns names of servers that should be blocked (malware records).
 */
export function blockedServers(
  results: Readonly<Record<string, OsvCheckResult>>,
): readonly string[] {
  return Object.entries(results)
    .filter(([, r]) => r.hasMalware)
    .map(([name]) => name);
}

/**
 * Returns names of servers that warrant a warning (high/critical CVE
 * but not confirmed malware).
 */
export function warningServers(
  results: Readonly<Record<string, OsvCheckResult>>,
): readonly string[] {
  return Object.entries(results)
    .filter(
      ([, r]) =>
        !r.hasMalware && (r.highestSeverity === "high" || r.highestSeverity === "critical"),
    )
    .map(([name]) => name);
}

/**
 * Compose a human-readable report for blocked + warning servers.
 * Returns empty string when neither category is populated.
 */
export function formatReport(results: Readonly<Record<string, OsvCheckResult>>): string {
  const lines: string[] = [];
  for (const [name, r] of Object.entries(results)) {
    if (!r.hasMalware && r.highestSeverity !== "high" && r.highestSeverity !== "critical") {
      continue;
    }
    const tag = r.hasMalware ? "MALWARE" : r.highestSeverity.toUpperCase();
    const pkgLabel = r.packageRef
      ? `${r.packageRef.ecosystem}:${r.packageRef.name}`
      : "(unknown package)";
    lines.push(`  [${tag}] ${name} → ${pkgLabel}`);
    for (const v of r.vulnerabilities.slice(0, 3)) {
      const aliasNote =
        v.aliases && v.aliases.length > 0 ? ` (${v.aliases.slice(0, 2).join(", ")})` : "";
      const summary = v.summary ? ` — ${v.summary.slice(0, 120)}` : "";
      lines.push(`      ${v.id}${aliasNote}${summary}`);
    }
    if (r.vulnerabilities.length > 3) {
      lines.push(`      … and ${r.vulnerabilities.length - 3} more`);
    }
  }
  return lines.join("\n");
}

// ── CLI pre-flight helper ──────────────────────────────────────

export interface PreflightOptions {
  /** Bypass the entire check (e.g. user passed --skip-malware-check). */
  readonly skip?: boolean;
  /** Treat high/critical CVEs as blocking (in addition to MAL- records). */
  readonly strict?: boolean;
  /** Per-package timeout. */
  readonly timeoutMs?: number;
  /** Test seam — override fetch implementation. */
  readonly fetchImpl?: typeof fetch;
  /** Sink for status output. Defaults to console.log/error. */
  readonly logger?: {
    readonly info: (msg: string) => void;
    readonly warn: (msg: string) => void;
    readonly error: (msg: string) => void;
  };
}

export interface PreflightVerdict {
  /** True when the install should proceed (no blocking findings). */
  readonly proceed: boolean;
  /** Server names with confirmed-malware findings. */
  readonly blocked: readonly string[];
  /** Server names with high/critical CVEs (not malware). */
  readonly warnings: readonly string[];
  /** Raw per-server results — for callers that want to render their own UI. */
  readonly results: Readonly<Record<string, OsvCheckResult>>;
}

/**
 * One-call pre-flight wrapper. Designed for CLI use sites:
 *
 *   const verdict = await preflight(servers, { skip: opts.skipMalwareCheck });
 *   if (!verdict.proceed) process.exit(1);
 *
 * Behaviour:
 *   - `skip:true` → returns `proceed:true` immediately, no network.
 *   - confirmed malware → blocks, logs "MALWARE" report, `proceed:false`.
 *   - high/critical CVE in non-strict mode → warns + proceeds.
 *   - high/critical CVE in strict mode → blocks like malware.
 *   - network failure or unsupported runner → logged at info level, no block.
 */
export async function preflight(
  servers: ReadonlyArray<MinimalServer & { readonly name: string }>,
  opts: PreflightOptions = {},
): Promise<PreflightVerdict> {
  const log = opts.logger ?? {
    info: (m: string) => console.log(m),
    warn: (m: string) => console.warn(m),
    error: (m: string) => console.error(m),
  };
  const empty: Readonly<Record<string, OsvCheckResult>> = Object.freeze({});
  if (opts.skip) {
    return { proceed: true, blocked: [], warnings: [], results: empty };
  }
  if (servers.length === 0) {
    return { proceed: true, blocked: [], warnings: [], results: empty };
  }
  const results = await checkServers(servers, {
    ...(typeof opts.timeoutMs === "number" ? { timeoutMs: opts.timeoutMs } : {}),
    ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
  });
  const blocked = blockedServers(results);
  const warnings = warningServers(results);
  const report = formatReport(results);

  // Surface skip/error notes (one line) so users know when a check was inconclusive.
  for (const [name, r] of Object.entries(results)) {
    if (r.skipped) {
      log.info(`  [skipped] ${name}: ${r.skipped.reason}`);
    } else if (r.error) {
      log.warn(`  [warn] OSV lookup failed for ${name}: ${r.error}`);
    }
  }

  if (blocked.length > 0) {
    log.error(
      `Aborting MCP install — ${blocked.length} server(s) match confirmed-malware records:`,
    );
    log.error(report);
    log.error("Re-run with --skip-malware-check to override (not recommended).");
    return { proceed: false, blocked, warnings, results };
  }

  if (warnings.length > 0) {
    if (opts.strict) {
      log.error(
        `Aborting MCP install (--strict) — ${warnings.length} server(s) have high/critical advisories:`,
      );
      log.error(report);
      return { proceed: false, blocked: warnings, warnings: [], results };
    }
    log.warn(
      `Proceeding with warnings — ${warnings.length} server(s) have high/critical advisories:`,
    );
    log.warn(report);
  }

  return { proceed: true, blocked, warnings, results };
}
