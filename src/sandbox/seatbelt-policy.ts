/**
 * macOS Apple Seatbelt SBPL (Sandbox Profile Language) policy generator + parser.
 *
 * Ported from the Codex pattern (openai/codex/codex-rs/sandboxing). macOS ships
 * `/usr/bin/sandbox-exec -p <policy>` to run a process under a Sandbox Profile
 * Language policy. The policy is an S-expression-like language:
 *
 *   (version 1)
 *   (deny default)
 *   (allow file-read* (subpath "/Users/me/safe"))
 *   (allow process-fork)
 *   (allow network-outbound (remote tcp "*:443"))
 *
 * Why WOTANN ships this: `kernel-sandbox.ts` is generic. macOS deployments deserve
 * battle-tested SBPL files for the agent's bash/python execution surface. Codex
 * ships hand-tuned policies; this module generates them programmatically based on
 * the operation being sandboxed (read-only / read-write / network-on / network-off).
 *
 * Public surface:
 *  - {@link SeatbeltAllow}, {@link SeatbeltPolicy} — pure data types
 *  - {@link buildPolicy} — pure constructor from options
 *  - {@link renderSbpl} — emits canonical SBPL text
 *  - {@link parseSbpl} — parses canonical SBPL text back into a policy
 *  - {@link READ_ONLY_WORKSPACE_POLICY}, {@link READ_WRITE_WORKSPACE_POLICY},
 *    {@link NET_OFFLINE_POLICY}, {@link INSTALL_POLICY} — preset factories
 *
 * All values are immutable: `buildPolicy` returns a frozen `SeatbeltPolicy` and
 * the `allows` list is `readonly`. Callers should not mutate returned objects.
 */

// ── Public types ──────────────────────────────────────────────────────────

/**
 * One `(allow ...)` rule in an SBPL policy. Discriminated by `kind`.
 *
 * The set is intentionally narrow — only the rules WOTANN actually generates
 * for agent bash/python execution. Adding a new rule requires updating
 * {@link renderAllow} and {@link parseAllow} together.
 */
export type SeatbeltAllow =
  | { readonly kind: "file-read"; readonly subpath: string }
  | { readonly kind: "file-read*"; readonly subpath: string }
  | { readonly kind: "file-write*"; readonly subpath: string }
  | { readonly kind: "process-fork" }
  | { readonly kind: "process-exec"; readonly paths?: readonly string[] }
  | {
      readonly kind: "network-outbound";
      readonly remote?: {
        readonly protocol: "tcp" | "udp";
        readonly host: string;
        readonly port: string;
      };
    }
  | { readonly kind: "system-socket" }
  | { readonly kind: "ipc-posix-shm" }
  | { readonly kind: "mach-lookup"; readonly names: readonly string[] };

/** A complete SBPL policy ready to feed `sandbox-exec -p`. */
export interface SeatbeltPolicy {
  readonly version: 1;
  /** When `true`, emits `(deny default)`. When `false`, emits `(allow default)`. */
  readonly defaultDeny: boolean;
  readonly allows: readonly SeatbeltAllow[];
}

/** Options accepted by {@link buildPolicy}. */
export interface BuildPolicyOptions {
  readonly defaultDeny?: boolean;
  readonly allows?: readonly SeatbeltAllow[];
}

// ── Validation helpers ────────────────────────────────────────────────────

/**
 * Reject paths that contain characters that would break SBPL string literals.
 * SBPL has no escape syntax we trust portably across macOS versions, so the
 * safest stance is to refuse double-quote and backslash entirely.
 *
 * Throws so misuse fails loud at policy-build time rather than producing a
 * malformed profile that `sandbox-exec` will silently reject at runtime.
 */
function assertSafeSbplString(value: string, context: string): void {
  if (typeof value !== "string") {
    throw new TypeError(`SBPL ${context} must be a string`);
  }
  if (value.length === 0) {
    throw new Error(`SBPL ${context} must not be empty`);
  }
  if (value.includes('"') || value.includes("\\")) {
    throw new Error(
      `SBPL ${context} contains forbidden character (quote or backslash): ${JSON.stringify(value)}`,
    );
  }
  // No raw newlines either — they would break the line-oriented format.
  if (value.includes("\n") || value.includes("\r")) {
    throw new Error(`SBPL ${context} contains newline: ${JSON.stringify(value)}`);
  }
}

/**
 * Run shell-escape style validation on every string field of an allow rule.
 * Called at build-time and re-asserted at render-time for defence-in-depth.
 */
function validateAllow(rule: SeatbeltAllow): void {
  switch (rule.kind) {
    case "file-read":
    case "file-read*":
    case "file-write*":
      assertSafeSbplString(rule.subpath, `${rule.kind} subpath`);
      return;
    case "process-fork":
    case "system-socket":
    case "ipc-posix-shm":
      return;
    case "process-exec":
      if (rule.paths) {
        for (const p of rule.paths) {
          assertSafeSbplString(p, "process-exec literal");
        }
      }
      return;
    case "network-outbound":
      if (rule.remote) {
        const { protocol, host, port } = rule.remote;
        if (protocol !== "tcp" && protocol !== "udp") {
          throw new Error(`network-outbound protocol must be tcp or udp (got ${String(protocol)})`);
        }
        assertSafeSbplString(host, "network-outbound host");
        assertSafeSbplString(port, "network-outbound port");
      }
      return;
    case "mach-lookup":
      if (!rule.names || rule.names.length === 0) {
        throw new Error("mach-lookup requires at least one name");
      }
      for (const n of rule.names) {
        assertSafeSbplString(n, "mach-lookup name");
      }
      return;
    default: {
      // Exhaustiveness check — TypeScript will error here if a kind is added.
      const _exhaustive: never = rule;
      throw new Error(`unknown SeatbeltAllow kind: ${JSON.stringify(_exhaustive)}`);
    }
  }
}

// ── Builder ───────────────────────────────────────────────────────────────

/**
 * Pure constructor. Validates each allow rule and returns a frozen policy.
 *
 * Use the preset factories ({@link READ_ONLY_WORKSPACE_POLICY} etc.) when one
 * fits — they encode lessons from the Codex/Sandboxing reference profiles.
 */
export function buildPolicy(opts: BuildPolicyOptions = {}): SeatbeltPolicy {
  const defaultDeny = opts.defaultDeny ?? true;
  const allows = opts.allows ?? [];
  for (const rule of allows) {
    validateAllow(rule);
  }
  // Freeze the rule list so callers cannot mutate it later.
  return Object.freeze({
    version: 1 as const,
    defaultDeny,
    allows: Object.freeze([...allows]),
  });
}

// ── Renderer ──────────────────────────────────────────────────────────────

/**
 * Render a single allow rule to its canonical SBPL form.
 *
 * Re-validates on the way out so a hand-constructed policy that bypassed
 * {@link buildPolicy} cannot smuggle an injection through.
 */
function renderAllow(rule: SeatbeltAllow): string {
  validateAllow(rule);
  switch (rule.kind) {
    case "file-read":
      return `(allow file-read (subpath "${rule.subpath}"))`;
    case "file-read*":
      return `(allow file-read* (subpath "${rule.subpath}"))`;
    case "file-write*":
      return `(allow file-write* (subpath "${rule.subpath}"))`;
    case "process-fork":
      return "(allow process-fork)";
    case "process-exec": {
      if (!rule.paths || rule.paths.length === 0) {
        return "(allow process-exec)";
      }
      // Each literal becomes its own (literal "...") clause, matching Codex.
      const literals = rule.paths.map((p) => `(literal "${p}")`).join(" ");
      return `(allow process-exec ${literals})`;
    }
    case "network-outbound":
      if (!rule.remote) {
        return "(allow network-outbound)";
      }
      return `(allow network-outbound (remote ${rule.remote.protocol} "${rule.remote.host}:${rule.remote.port}"))`;
    case "system-socket":
      return "(allow system-socket)";
    case "ipc-posix-shm":
      return "(allow ipc-posix-shm)";
    case "mach-lookup": {
      const names = rule.names.map((n) => `(global-name "${n}")`).join(" ");
      return `(allow mach-lookup ${names})`;
    }
    default: {
      const _exhaustive: never = rule;
      throw new Error(`unknown SeatbeltAllow kind: ${JSON.stringify(_exhaustive)}`);
    }
  }
}

/**
 * Render a complete policy to canonical SBPL text.
 *
 * Output shape (one S-expression per line, trailing newline):
 *   (version 1)
 *   (deny default)        ;; or (allow default)
 *   (allow ...)           ;; one per allow rule, in input order
 */
export function renderSbpl(policy: SeatbeltPolicy): string {
  if (policy.version !== 1) {
    throw new Error(`unsupported SBPL version: ${String(policy.version)}`);
  }
  const lines: string[] = ["(version 1)"];
  lines.push(policy.defaultDeny ? "(deny default)" : "(allow default)");
  for (const rule of policy.allows) {
    lines.push(renderAllow(rule));
  }
  return `${lines.join("\n")}\n`;
}

// ── Parser ────────────────────────────────────────────────────────────────

/** Result of {@link parseSbpl}. */
export type ParseResult =
  | { readonly ok: true; readonly policy: SeatbeltPolicy }
  | { readonly ok: false; readonly error: string };

/**
 * Tokenize an SBPL source into S-expression tokens. Strings, parens, and bare
 * symbols are all distinguished. Comments (`;` to end-of-line) and whitespace
 * are skipped.
 *
 * Returns a flat array of tokens. The parser walks them with a cursor.
 */
type Token =
  | { readonly type: "lparen" }
  | { readonly type: "rparen" }
  | { readonly type: "symbol"; readonly value: string }
  | { readonly type: "string"; readonly value: string };

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const n = source.length;
  while (i < n) {
    const ch = source[i];
    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
      i += 1;
      continue;
    }
    if (ch === ";") {
      // Comment to end of line.
      while (i < n && source[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "(") {
      tokens.push({ type: "lparen" });
      i += 1;
      continue;
    }
    if (ch === ")") {
      tokens.push({ type: "rparen" });
      i += 1;
      continue;
    }
    if (ch === '"') {
      // Simple string — no escapes (we forbid them at build-time too).
      let j = i + 1;
      while (j < n && source[j] !== '"') {
        if (source[j] === "\\") {
          throw new Error("backslash in SBPL string is not supported");
        }
        j += 1;
      }
      if (j >= n) {
        throw new Error("unterminated SBPL string literal");
      }
      tokens.push({ type: "string", value: source.slice(i + 1, j) });
      i = j + 1;
      continue;
    }
    // Bare symbol: read until whitespace or paren.
    let j = i;
    while (
      j < n &&
      source[j] !== " " &&
      source[j] !== "\t" &&
      source[j] !== "\n" &&
      source[j] !== "\r" &&
      source[j] !== "(" &&
      source[j] !== ")" &&
      source[j] !== ";"
    ) {
      j += 1;
    }
    tokens.push({ type: "symbol", value: source.slice(i, j) });
    i = j;
  }
  return tokens;
}

/** A nested S-expression — either a leaf (string/symbol) or a list. */
type Sexp =
  | { readonly type: "list"; readonly items: readonly Sexp[] }
  | { readonly type: "symbol"; readonly value: string }
  | { readonly type: "string"; readonly value: string };

function parseSexps(tokens: Token[]): Sexp[] {
  let cursor = 0;
  function parseOne(): Sexp {
    if (cursor >= tokens.length) {
      throw new Error("unexpected end of SBPL input");
    }
    const tok = tokens[cursor]!;
    if (tok.type === "lparen") {
      cursor += 1;
      const items: Sexp[] = [];
      while (cursor < tokens.length && tokens[cursor]!.type !== "rparen") {
        items.push(parseOne());
      }
      if (cursor >= tokens.length) {
        throw new Error("unbalanced parens in SBPL input");
      }
      cursor += 1; // consume rparen
      return { type: "list", items };
    }
    if (tok.type === "rparen") {
      throw new Error("unexpected ) in SBPL input");
    }
    cursor += 1;
    return tok;
  }
  const out: Sexp[] = [];
  while (cursor < tokens.length) {
    out.push(parseOne());
  }
  return out;
}

function asSymbol(s: Sexp, ctx: string): string {
  if (s.type !== "symbol") {
    throw new Error(`expected symbol in ${ctx}`);
  }
  return s.value;
}

function asString(s: Sexp, ctx: string): string {
  if (s.type !== "string") {
    throw new Error(`expected string in ${ctx}`);
  }
  return s.value;
}

function asList(s: Sexp, ctx: string): readonly Sexp[] {
  if (s.type !== "list") {
    throw new Error(`expected list in ${ctx}`);
  }
  return s.items;
}

/**
 * Decode a single `(allow ...)` form into a {@link SeatbeltAllow}.
 *
 * The shape is:  (allow <kind> [args...])
 *
 * For each known kind we mirror the renderer's structure exactly so a
 * render -> parse round-trip is lossless.
 */
function parseAllow(form: readonly Sexp[]): SeatbeltAllow {
  // form already has the leading `allow` symbol stripped.
  if (form.length === 0) {
    throw new Error("empty allow form");
  }
  const kind = asSymbol(form[0]!, "allow kind");
  switch (kind) {
    case "file-read":
    case "file-read*":
    case "file-write*": {
      if (form.length !== 2) {
        throw new Error(`${kind} requires (subpath "...")`);
      }
      const inner = asList(form[1]!, `${kind} body`);
      if (inner.length !== 2 || inner[0]!.type !== "symbol" || inner[0]!.value !== "subpath") {
        throw new Error(`${kind} body must be (subpath "...")`);
      }
      const subpath = asString(inner[1]!, `${kind} subpath value`);
      if (kind === "file-read") return { kind: "file-read", subpath };
      if (kind === "file-read*") return { kind: "file-read*", subpath };
      return { kind: "file-write*", subpath };
    }
    case "process-fork":
      return { kind: "process-fork" };
    case "process-exec": {
      if (form.length === 1) {
        return { kind: "process-exec" };
      }
      const paths: string[] = [];
      for (let i = 1; i < form.length; i++) {
        const inner = asList(form[i]!, "process-exec literal");
        if (inner.length !== 2 || inner[0]!.type !== "symbol" || inner[0]!.value !== "literal") {
          throw new Error(`process-exec args must be (literal "...")`);
        }
        paths.push(asString(inner[1]!, "process-exec literal value"));
      }
      return { kind: "process-exec", paths };
    }
    case "network-outbound": {
      if (form.length === 1) {
        return { kind: "network-outbound" };
      }
      if (form.length !== 2) {
        throw new Error("network-outbound takes 0 or 1 arguments");
      }
      const inner = asList(form[1]!, "network-outbound body");
      if (inner.length !== 3 || inner[0]!.type !== "symbol" || inner[0]!.value !== "remote") {
        throw new Error('network-outbound body must be (remote <proto> "host:port")');
      }
      const protocol = asSymbol(inner[1]!, "network-outbound protocol");
      if (protocol !== "tcp" && protocol !== "udp") {
        throw new Error(`network-outbound protocol must be tcp or udp (got ${protocol})`);
      }
      const hostPort = asString(inner[2]!, "network-outbound host:port");
      const colon = hostPort.lastIndexOf(":");
      if (colon < 0) {
        throw new Error(`network-outbound expects "host:port" (got ${JSON.stringify(hostPort)})`);
      }
      const host = hostPort.slice(0, colon);
      const port = hostPort.slice(colon + 1);
      return {
        kind: "network-outbound",
        remote: { protocol, host, port },
      };
    }
    case "system-socket":
      return { kind: "system-socket" };
    case "ipc-posix-shm":
      return { kind: "ipc-posix-shm" };
    case "mach-lookup": {
      if (form.length < 2) {
        throw new Error("mach-lookup requires at least one (global-name ...)");
      }
      const names: string[] = [];
      for (let i = 1; i < form.length; i++) {
        const inner = asList(form[i]!, "mach-lookup global-name");
        if (
          inner.length !== 2 ||
          inner[0]!.type !== "symbol" ||
          inner[0]!.value !== "global-name"
        ) {
          throw new Error('mach-lookup args must be (global-name "...")');
        }
        names.push(asString(inner[1]!, "mach-lookup global-name value"));
      }
      return { kind: "mach-lookup", names };
    }
    default:
      throw new Error(`unknown allow kind: ${kind}`);
  }
}

/**
 * Parse an SBPL document back into a {@link SeatbeltPolicy}.
 *
 * Returns a discriminated result rather than throwing — callers loading a file
 * from disk should not need a try/catch wrapper for the common "malformed"
 * case. Internal errors during validation are still surfaced via `error`.
 */
export function parseSbpl(source: string): ParseResult {
  try {
    const tokens = tokenize(source);
    const forms = parseSexps(tokens);
    if (forms.length === 0) {
      return { ok: false, error: "empty SBPL document" };
    }

    let cursor = 0;
    // (version 1)
    {
      const head = forms[cursor++];
      if (!head || head.type !== "list") {
        return { ok: false, error: "first form must be (version N)" };
      }
      if (
        head.items.length !== 2 ||
        head.items[0]!.type !== "symbol" ||
        head.items[0]!.value !== "version" ||
        head.items[1]!.type !== "symbol" ||
        head.items[1]!.value !== "1"
      ) {
        return { ok: false, error: "first form must be (version 1)" };
      }
    }

    // (deny default) or (allow default)
    let defaultDeny = true;
    if (cursor < forms.length) {
      const next = forms[cursor];
      if (
        next &&
        next.type === "list" &&
        next.items.length === 2 &&
        next.items[1]!.type === "symbol" &&
        next.items[1]!.value === "default"
      ) {
        const head = next.items[0]!;
        if (head.type === "symbol" && head.value === "deny") {
          defaultDeny = true;
          cursor += 1;
        } else if (head.type === "symbol" && head.value === "allow") {
          defaultDeny = false;
          cursor += 1;
        }
      }
    }

    const allows: SeatbeltAllow[] = [];
    for (; cursor < forms.length; cursor++) {
      const form = forms[cursor]!;
      if (form.type !== "list" || form.items.length === 0) {
        return { ok: false, error: "expected (allow ...) form" };
      }
      const head = form.items[0]!;
      if (head.type !== "symbol" || head.value !== "allow") {
        return {
          ok: false,
          error: `expected allow form, got ${head.type === "symbol" ? head.value : head.type}`,
        };
      }
      allows.push(parseAllow(form.items.slice(1)));
    }

    return {
      ok: true,
      policy: buildPolicy({ defaultDeny, allows }),
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

// ── Preset factories ──────────────────────────────────────────────────────

/**
 * Read-only access to a single workspace path. Process fork/exec are allowed
 * because shells need them; network is denied by absence.
 *
 * Mirrors Codex's `ReadOnly` preset.
 */
export function READ_ONLY_WORKSPACE_POLICY(workspace: string): SeatbeltPolicy {
  return buildPolicy({
    defaultDeny: true,
    allows: [
      { kind: "file-read*", subpath: workspace },
      { kind: "file-read*", subpath: "/usr" },
      { kind: "file-read*", subpath: "/bin" },
      { kind: "file-read*", subpath: "/sbin" },
      { kind: "file-read*", subpath: "/System" },
      { kind: "process-fork" },
      { kind: "process-exec" },
      { kind: "system-socket" },
      { kind: "ipc-posix-shm" },
    ],
  });
}

/**
 * Read + write within a workspace, but no network. Suitable for most agent
 * code-generation steps that produce files but should not hit the network.
 */
export function READ_WRITE_WORKSPACE_POLICY(workspace: string): SeatbeltPolicy {
  return buildPolicy({
    defaultDeny: true,
    allows: [
      { kind: "file-read*", subpath: workspace },
      { kind: "file-read*", subpath: "/usr" },
      { kind: "file-read*", subpath: "/bin" },
      { kind: "file-read*", subpath: "/sbin" },
      { kind: "file-read*", subpath: "/System" },
      { kind: "file-write*", subpath: workspace },
      { kind: "process-fork" },
      { kind: "process-exec" },
      { kind: "system-socket" },
      { kind: "ipc-posix-shm" },
    ],
  });
}

/**
 * Read + write in workspace + tmp, with network entirely off. The strictest
 * "do real work but cannot exfiltrate" stance.
 */
export function NET_OFFLINE_POLICY(workspace: string, tmpDir = "/tmp"): SeatbeltPolicy {
  return buildPolicy({
    defaultDeny: true,
    allows: [
      { kind: "file-read*", subpath: workspace },
      { kind: "file-read*", subpath: "/usr" },
      { kind: "file-read*", subpath: "/bin" },
      { kind: "file-read*", subpath: "/sbin" },
      { kind: "file-read*", subpath: "/System" },
      { kind: "file-read*", subpath: tmpDir },
      { kind: "file-write*", subpath: workspace },
      { kind: "file-write*", subpath: tmpDir },
      { kind: "process-fork" },
      { kind: "process-exec" },
      { kind: "ipc-posix-shm" },
      // Note: no system-socket, no network-outbound.
    ],
  });
}

/**
 * Read + write workspace + tmp + outbound HTTPS only. Shaped for `pip install`,
 * `npm install`, and similar package fetches that need 443 but nothing else.
 */
export function INSTALL_POLICY(workspace: string, tmpDir = "/tmp"): SeatbeltPolicy {
  return buildPolicy({
    defaultDeny: true,
    allows: [
      { kind: "file-read*", subpath: workspace },
      { kind: "file-read*", subpath: "/usr" },
      { kind: "file-read*", subpath: "/bin" },
      { kind: "file-read*", subpath: "/sbin" },
      { kind: "file-read*", subpath: "/System" },
      { kind: "file-read*", subpath: tmpDir },
      { kind: "file-write*", subpath: workspace },
      { kind: "file-write*", subpath: tmpDir },
      { kind: "process-fork" },
      { kind: "process-exec" },
      { kind: "system-socket" },
      { kind: "ipc-posix-shm" },
      {
        kind: "network-outbound",
        remote: { protocol: "tcp", host: "*", port: "443" },
      },
    ],
  });
}
