/**
 * Skill Quarantine — provenance-mismatch gate for fetched skills.
 *
 * Companion to {@link import("../skills/skill-source-adapter.js").SkillSource}.
 * Hermes' skills_hub keeps untrusted skills in a `.hub/quarantine/` dir
 * until they pass a security scan. We mirror the policy in pure data:
 * for each fetched manifest, decide quarantine vs. activation based on
 *   - hash mismatch with the lock file (something changed under us),
 *   - trust level (community gets quarantined by default),
 *   - explicit deny rules (manifest references files outside its dir,
 *     contains a known-bad pattern, etc.).
 *
 * The marketplace loader consumes the verdict; this module owns no I/O,
 * no file moves, no DB. That's deliberate: it's pure-function policy
 * evaluation, dead-easy to test, no per-OS quirks.
 *
 * Quality bars:
 *   - QB#3: every reject path returns a structured `reason` so the
 *     loader can surface a useful error to the user.
 *   - QB#7: policy is constructed per-call; nothing is cached on the
 *     module. Two simultaneous evaluations do not share state.
 *   - All public types are `readonly`.
 */

import type {
  SkillManifest,
  SkillLockFile,
  SkillTrustLevel,
} from "../skills/skill-source-adapter.js";

/** Why a manifest was quarantined. Tagged so callers can render messages. */
export type QuarantineReason =
  | "hash_mismatch"
  | "untrusted_source"
  | "path_traversal"
  | "denied_pattern"
  | "missing_skill_md"
  | "exceeds_size_limit";

/** Verdict from {@link evaluateQuarantine}. */
export type QuarantineVerdict =
  | { readonly kind: "allow"; readonly trustLevel: SkillTrustLevel }
  | {
      readonly kind: "quarantine";
      readonly reason: QuarantineReason;
      readonly detail?: string;
    };

/** Configuration for the quarantine policy. */
export interface QuarantinePolicy {
  /** Lock file used to validate hashes for already-installed skills. */
  readonly lockFile: SkillLockFile;
  /**
   * If true, every `community` manifest is quarantined regardless of
   * other checks. Use for high-security tenants. Default: false (only
   * actively-bad manifests are quarantined).
   */
  readonly strictMode?: boolean;
  /** Hard byte cap for combined file sizes; default 5MB. */
  readonly maxBytes?: number;
  /** Deny these regex patterns in any file body. */
  readonly deniedPatterns?: readonly RegExp[];
}

const DEFAULT_MAX_BYTES = 5 * 1024 * 1024;

/**
 * Patterns that are unconditionally denied. These are dangerous shapes
 * that no legitimate skill should contain in its committed text. The
 * list is intentionally short — the goal is to catch the obvious
 * exfil/RCE attempts, not to be a real AV scanner.
 */
const ALWAYS_DENIED: readonly RegExp[] = [
  /eval\s*\(\s*atob/i,
  /child_process.*exec.*base64/i,
  /\.constructor\s*\(\s*['"]return/i,
];

/**
 * Returns true if any path in `files` would escape its containing dir
 * via traversal segments. Paths are bundle-relative; `..` is always a
 * red flag.
 */
function hasPathTraversal(files: Readonly<Record<string, string>>): boolean {
  for (const path of Object.keys(files)) {
    const normalized = path.replace(/\\/g, "/");
    if (
      normalized.startsWith("/") ||
      normalized.includes("..") ||
      /^[A-Za-z]:/.test(normalized) // Windows-drive prefix
    ) {
      return true;
    }
  }
  return false;
}

/** Compute total byte size of a manifest's files. */
function totalBytes(files: Readonly<Record<string, string>>): number {
  let bytes = 0;
  for (const value of Object.values(files)) bytes += Buffer.byteLength(value, "utf-8");
  return bytes;
}

/**
 * Evaluate a fetched manifest against a quarantine policy. Pure
 * function — no I/O. Returns a verdict the caller (the marketplace
 * loader) acts on.
 */
export function evaluateQuarantine(
  manifest: SkillManifest,
  policy: QuarantinePolicy,
): QuarantineVerdict {
  // 1. Path traversal check first — most dangerous shape.
  if (hasPathTraversal(manifest.files)) {
    return { kind: "quarantine", reason: "path_traversal" };
  }

  // 2. Manifest must contain SKILL.md (the loader's contract).
  if (manifest.files["SKILL.md"] === undefined) {
    return { kind: "quarantine", reason: "missing_skill_md" };
  }

  // 3. Size cap.
  const maxBytes = policy.maxBytes ?? DEFAULT_MAX_BYTES;
  const bytes = totalBytes(manifest.files);
  if (bytes > maxBytes) {
    return {
      kind: "quarantine",
      reason: "exceeds_size_limit",
      detail: `${bytes} > ${maxBytes}`,
    };
  }

  // 4. Hash mismatch with locked entry — something changed under us.
  const locked = policy.lockFile.entries[manifest.name];
  if (locked && locked.hash !== manifest.contentHash) {
    return {
      kind: "quarantine",
      reason: "hash_mismatch",
      detail: `expected ${locked.hash.slice(0, 12)}, got ${manifest.contentHash.slice(0, 12)}`,
    };
  }

  // 5. Denied pattern scan — combined always-denied + caller's list.
  const allDenied = [...ALWAYS_DENIED, ...(policy.deniedPatterns ?? [])];
  for (const [path, body] of Object.entries(manifest.files)) {
    for (const pattern of allDenied) {
      if (pattern.test(body)) {
        return {
          kind: "quarantine",
          reason: "denied_pattern",
          detail: `${path}: ${pattern.source.slice(0, 40)}`,
        };
      }
    }
  }

  // 6. Strict mode — community trust level always quarantined.
  if (policy.strictMode === true && manifest.trustLevel === "community") {
    return {
      kind: "quarantine",
      reason: "untrusted_source",
      detail: `strict mode enabled; community sources are blocked`,
    };
  }

  return { kind: "allow", trustLevel: manifest.trustLevel };
}

/**
 * In-memory quarantine ledger. Tracks which manifests are quarantined
 * and why, so a UI can list them. Per-instance state (QB#7) — never
 * shared across calls.
 */
export class QuarantineLedger {
  private readonly entries: Map<
    string,
    { readonly manifest: SkillManifest; readonly verdict: QuarantineVerdict }
  > = new Map();

  /** Record a verdict. Idempotent; the latest verdict wins. */
  record(manifest: SkillManifest, verdict: QuarantineVerdict): void {
    this.entries.set(manifest.name, { manifest, verdict });
  }

  /** All currently-quarantined manifests in insertion order. */
  listQuarantined(): readonly {
    readonly manifest: SkillManifest;
    readonly reason: QuarantineReason;
  }[] {
    const out: { manifest: SkillManifest; reason: QuarantineReason }[] = [];
    for (const { manifest, verdict } of this.entries.values()) {
      if (verdict.kind === "quarantine") {
        out.push({ manifest, reason: verdict.reason });
      }
    }
    return out;
  }

  /** Look up the verdict for a previously-recorded manifest. */
  verdictFor(name: string): QuarantineVerdict | null {
    return this.entries.get(name)?.verdict ?? null;
  }

  /** Total count of records (allow + quarantine). */
  size(): number {
    return this.entries.size;
  }
}
