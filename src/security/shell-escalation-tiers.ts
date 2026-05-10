/**
 * shell-escalation-tiers — Codex-style escalating shell permission tiers.
 *
 * Port of the `shell-escalation` pattern from openai/codex
 * (codex-rs/shell-escalation). Defines 4 tiers of shell-command
 * permissions, each with explicit escalation policy:
 *
 *   - tier 0 (read-only): file reads, ls, cat, grep, git log
 *   - tier 1 (dev): npm install, edit files in workspace, git commit
 *   - tier 2 (system): apt/brew install, system services, sudo
 *   - tier 3 (dangerous): rm -rf, dd, force-push, drop-database
 *
 * Each command is classified by the leading binary + arg shape.
 * Higher tiers require the user (or policy) to explicitly authorize
 * up to that tier.
 *
 * This is the POLICY LAYER. The actual blocking happens in
 * src/security/command-sanitizer.ts (already shipped) + sandbox
 * backends. This module computes the required tier from a command
 * and reports back so callers can decide.
 *
 * Composes with bash-arity-policy (which checks per-command arg
 * counts) — escalation tier covers WHAT the command does, arity
 * covers HOW THE COMMAND IS BEING CALLED.
 *
 * Quality bars:
 *   - QB#1 immutable: tier rules + verdicts readonly + frozen
 *   - QB#3 honest: tagged result; never throws
 *   - QB#7 stateless: pure function
 *   - QB#11 sibling-site: composes with command-sanitizer + bash-arity
 *   - QB#19 zombie-free: every export has runtime callers via tests
 *
 * Source: github.com/openai/codex/tree/main/codex-rs/shell-escalation
 */

// ── Public types ─────────────────────────────────────────────────────

export type ShellTier = 0 | 1 | 2 | 3;

export const TIER_NAMES: Readonly<Record<ShellTier, string>> = Object.freeze({
  0: "read-only",
  1: "dev",
  2: "system",
  3: "dangerous",
});

export interface TierClassification {
  readonly tier: ShellTier;
  readonly tierName: string;
  readonly command: string;
  readonly reason: string;
}

export type EscalationDecision =
  | { readonly action: "allow"; readonly required: ShellTier; readonly authorized: ShellTier }
  | {
      readonly action: "escalate-required";
      readonly required: ShellTier;
      readonly authorized: ShellTier;
      readonly missing: ShellTier;
      readonly reason: string;
    }
  | {
      readonly action: "blocked";
      readonly reason: string;
    };

// ── Tier rules ───────────────────────────────────────────────────────

/** Commands that NEVER mutate state (tier 0). */
const TIER_0_BINARIES: ReadonlySet<string> = new Set([
  "ls",
  "cat",
  "head",
  "tail",
  "wc",
  "grep",
  "egrep",
  "fgrep",
  "find",
  "tree",
  "file",
  "stat",
  "du",
  "df",
  "pwd",
  "echo",
  "printf",
  "which",
  "type",
  "whereis",
  "uname",
  "hostname",
  "date",
  "uptime",
  "ps",
  "top",
  "env",
  "history",
  "tty",
  "id",
  "whoami",
  "groups",
  "diff",
  "comm",
  "sort",
  "uniq",
  "cut",
  "tr",
  "rev",
  "less",
  "more",
  "sed", // n.b. sed is read-only WHEN no -i flag; we re-classify -i as tier 1
  "awk",
  "jq",
  "yq",
  "xmllint",
  "tac",
  "od",
  "hexdump",
]);

/** Read-only git operations. */
const GIT_TIER_0: ReadonlySet<string> = new Set([
  "log",
  "diff",
  "status",
  "branch",
  "tag",
  "show",
  "blame",
  "reflog",
  "stash",
  "config",
  "remote",
  "ls-files",
  "ls-tree",
  "rev-parse",
  "rev-list",
]);

/** Dev workflow commands (tier 1). */
const TIER_1_BINARIES: ReadonlySet<string> = new Set([
  "npm",
  "yarn",
  "pnpm",
  "bun",
  "node",
  "tsx",
  "deno",
  "tsc",
  "vitest",
  "jest",
  "mocha",
  "eslint",
  "prettier",
  "biome",
  "python",
  "python3",
  "pip",
  "pip3",
  "uv",
  "poetry",
  "pipx",
  "ruff",
  "mypy",
  "go",
  "cargo",
  "rustc",
  "rustup",
  "java",
  "mvn",
  "gradle",
  "make",
  "ninja",
  "cmake",
  "ruby",
  "gem",
  "bundle",
  "rake",
  "bash",
  "sh",
  "zsh",
  "fish",
  "mkdir",
  "touch",
  "cp",
  "mv",
  "ln",
  "rmdir",
  "tar",
  "zip",
  "unzip",
  "gzip",
  "gunzip",
  "curl",
  "wget",
  "http",
  "httpie",
  "ssh",
  "scp",
  "rsync",
  "git", // most git ops; tier elevated below
  "code",
  "cursor",
  "subl",
]);

/** System-level commands (tier 2). */
const TIER_2_BINARIES: ReadonlySet<string> = new Set([
  "sudo",
  "su",
  "doas",
  "apt",
  "apt-get",
  "brew",
  "dnf",
  "yum",
  "pacman",
  "snap",
  "systemctl",
  "service",
  "launchctl",
  "killall",
  "pkill",
  "iptables",
  "ufw",
  "firewall-cmd",
  "ifconfig",
  "ip",
  "route",
  "netstat",
  "ss",
  "mount",
  "umount",
  "fdisk",
  "diskutil",
  "fsck",
  "useradd",
  "usermod",
  "userdel",
  "groupadd",
  "passwd",
  "chsh",
  "chpasswd",
  "chmod",
  "chown",
  "chgrp",
  "setfacl",
  "getfacl",
  "docker",
  "podman",
  "kubectl",
  "k9s",
  "helm",
]);

/** Dangerous commands (tier 3). */
const TIER_3_BINARIES: ReadonlySet<string> = new Set([
  "rm",
  "shred",
  "dd",
  "mkfs",
  "fdisk",
  "format",
  "wipefs",
  "shutdown",
  "halt",
  "reboot",
  "poweroff",
]);

const DANGEROUS_GIT_VERBS: ReadonlySet<string> = new Set([
  "push", // not always tier-3, but force-push is — checked via flag scan
  "reset",
  "rebase",
  "filter-branch",
  "filter-repo",
  "clean", // -fd is tier-3
  "checkout", // can lose work
  "switch", // can lose work
  "restore",
  "merge", // can fast-forward dangerously
]);

// ── Helpers ──────────────────────────────────────────────────────────

function stripWrappers(tokens: readonly string[]): readonly string[] {
  const wrappers = new Set(["sudo", "doas", "nice", "ionice"]);
  let i = 0;
  while (i < tokens.length) {
    const t = tokens[i];
    if (t === undefined) break;
    if (wrappers.has(t)) {
      i += 1;
      continue;
    }
    if (t === "env") {
      i += 1;
      while (i < tokens.length && /^[A-Z_][A-Z0-9_]*=/i.test(tokens[i] ?? "")) {
        i += 1;
      }
      continue;
    }
    break;
  }
  return tokens.slice(i);
}

function classifyGit(args: readonly string[]): ShellTier {
  const verb = args[0];
  if (!verb) return 1;
  if (GIT_TIER_0.has(verb)) return 0;
  if (DANGEROUS_GIT_VERBS.has(verb)) {
    // git push --force / -f → tier-3
    if (
      verb === "push" &&
      args.some((a) => a === "--force" || a === "-f" || a.startsWith("--force-"))
    ) {
      return 3;
    }
    if (verb === "reset" && args.some((a) => a === "--hard")) return 3;
    if (verb === "clean" && args.some((a) => /^-[fdx]+$/.test(a))) return 3;
    if (verb === "filter-branch" || verb === "filter-repo") return 3;
    return 2;
  }
  return 1;
}

function classifyChmodChown(binary: string, args: readonly string[]): ShellTier {
  // chmod 777 / chown root → tier-3
  if (binary === "chmod" && args.some((a) => a === "777" || a === "+s" || a.includes("u+s")))
    return 3;
  if (binary === "chown" && args.some((a) => a === "root" || a.startsWith("root:"))) return 3;
  return 2;
}

function classifyBinary(binary: string, args: readonly string[]): TierClassification {
  if (TIER_3_BINARIES.has(binary)) {
    return Object.freeze({
      tier: 3,
      tierName: TIER_NAMES[3],
      command: binary,
      reason: `${binary} is in the dangerous-binary set`,
    });
  }
  if (binary === "chmod" || binary === "chown" || binary === "chgrp") {
    const tier = classifyChmodChown(binary, args);
    return Object.freeze({
      tier,
      tierName: TIER_NAMES[tier],
      command: binary,
      reason:
        tier === 3
          ? `${binary} with system-level args (777 / root / +s)`
          : `${binary} is a system-level permission change`,
    });
  }
  if (binary === "git") {
    const tier = classifyGit(args);
    return Object.freeze({
      tier,
      tierName: TIER_NAMES[tier],
      command: binary,
      reason:
        tier === 0
          ? `git ${args[0] ?? ""} is read-only`
          : tier === 3
            ? `git ${args[0] ?? ""} with destructive flags`
            : `git ${args[0] ?? ""} mutates state`,
    });
  }
  if (TIER_2_BINARIES.has(binary)) {
    return Object.freeze({
      tier: 2,
      tierName: TIER_NAMES[2],
      command: binary,
      reason: `${binary} is system-level`,
    });
  }
  // sed -i mutates in place → tier 1 not 0
  if (binary === "sed" && args.some((a) => a === "-i" || a.startsWith("-i"))) {
    return Object.freeze({
      tier: 1,
      tierName: TIER_NAMES[1],
      command: binary,
      reason: `sed -i edits in place`,
    });
  }
  if (TIER_1_BINARIES.has(binary)) {
    return Object.freeze({
      tier: 1,
      tierName: TIER_NAMES[1],
      command: binary,
      reason: `${binary} is a dev workflow command`,
    });
  }
  if (TIER_0_BINARIES.has(binary)) {
    return Object.freeze({
      tier: 0,
      tierName: TIER_NAMES[0],
      command: binary,
      reason: `${binary} is read-only`,
    });
  }
  // Unknown binary — be conservative: tier 1 (dev) by default
  return Object.freeze({
    tier: 1,
    tierName: TIER_NAMES[1],
    command: binary,
    reason: `${binary} is unrecognized; defaulting to dev tier`,
  });
}

// ── Public API ───────────────────────────────────────────────────────

/**
 * Classify a tokenized command into a ShellTier. Pure: same input
 * always produces same output.
 */
export function classifyCommand(tokens: readonly string[]): TierClassification {
  if (tokens.length === 0) {
    return Object.freeze({
      tier: 0,
      tierName: TIER_NAMES[0],
      command: "",
      reason: "empty command",
    });
  }
  const stripped = stripWrappers(tokens);
  const binary = stripped[0];
  if (!binary) {
    return Object.freeze({
      tier: 2,
      tierName: TIER_NAMES[2],
      command: "",
      reason: "wrapper-only command (e.g. bare sudo) — system tier",
    });
  }
  return classifyBinary(binary, stripped.slice(1));
}

export function classifyCommandLine(commandLine: string): TierClassification {
  const tokens = commandLine
    .trim()
    .split(/\s+/)
    .filter((s) => s.length > 0);
  return classifyCommand(tokens);
}

/**
 * Decide whether a classified command may execute given the user's
 * authorized tier.
 */
export function decideEscalation(
  classification: TierClassification,
  authorizedTier: ShellTier,
): EscalationDecision {
  if (classification.tier <= authorizedTier) {
    return Object.freeze({
      action: "allow",
      required: classification.tier,
      authorized: authorizedTier,
    });
  }
  return Object.freeze({
    action: "escalate-required",
    required: classification.tier,
    authorized: authorizedTier,
    missing: (classification.tier - authorizedTier) as ShellTier,
    reason:
      `command requires tier ${classification.tier} (${classification.tierName}); ` +
      `current authorization is tier ${authorizedTier} (${TIER_NAMES[authorizedTier]})`,
  });
}

/** Convenience: classify + decide in one call. */
export function checkCommand(
  commandLine: string,
  authorizedTier: ShellTier,
): { readonly classification: TierClassification; readonly decision: EscalationDecision } {
  const classification = classifyCommandLine(commandLine);
  const decision = decideEscalation(classification, authorizedTier);
  return Object.freeze({ classification, decision });
}
