/**
 * Anthropic Agent Skills v1 spec validator — port of the validation
 * rules from anthropics/skills (spec at https://agentskills.io/specification).
 *
 * WHAT
 *   The official v1 spec defines hard constraints on SKILL.md frontmatter:
 *     - `name`     required, 1..64 chars, [a-z0-9-], no leading/trailing
 *                  hyphen, no consecutive hyphens, MUST equal parent dir
 *     - `description` required, 1..1024 chars, non-empty after trim
 *     - `license`  optional, free-form string
 *     - `compatibility` optional, 1..500 chars
 *     - `metadata` optional, string→string map
 *     - `allowed-tools` optional, space-separated string (experimental)
 *
 *   WOTANN's skills loader (src/skills/loader.ts) parses frontmatter via
 *   YAML but does NOT enforce these constraints. A skill with `name: PDF`
 *   (uppercase) or a 5000-char description currently loads silently and
 *   may break downstream agents that DO enforce the spec (Anthropic's
 *   own runtime, claude.ai upload, the Skills API).
 *
 *   This module is a pure validator. Given parsed frontmatter (plus the
 *   parent directory name when known), it returns a discriminated-union
 *   result describing every spec violation. The loader can call this
 *   before registering a skill and reject non-conforming bundles or
 *   surface warnings to the user.
 *
 * WHY (leverage)
 *   - Every skill imported from anthropics/skills, mattpocock/skills,
 *     gstack, or any third-party bundle needs to be re-validated. This
 *     module is the single source of truth.
 *   - Catches typos early (LICENSE.txt missing, name has uppercase).
 *   - Lets us GENERATE compliant skills from internal templates and
 *     verify the output before shipping.
 *
 * QUALITY BARS
 *   QB#3  honest result: returns {ok:true} or {ok:false, errors[]} —
 *         never throws. Caller decides whether to log, warn, or reject.
 *   QB#7  zero module-globals. Pure function, no caches, no env reads.
 *   QB#10 errors quote the offending value verbatim.
 *   QB#13 zero process.env reads.
 *   QB#19 zero zombie methods — every export is reachable from tests.
 *
 * Reference: https://agentskills.io/specification (v1)
 */

// ── Types ───────────────────────────────────────────────────

/** Parsed SKILL.md frontmatter — only the fields the spec defines. */
export interface SkillFrontmatterInput {
  readonly name?: unknown;
  readonly description?: unknown;
  readonly license?: unknown;
  readonly compatibility?: unknown;
  readonly metadata?: unknown;
  readonly "allowed-tools"?: unknown;
}

/** Optional context passed to the validator. */
export interface ValidationContext {
  /**
   * Parent directory basename. When provided, the validator checks
   * that the `name` field matches it exactly (spec requirement).
   * Pass `undefined` when validating frontmatter from a flat
   * SKILL.md that isn't in a named directory (e.g. test fixtures).
   */
  readonly parentDirectoryName?: string;
}

/** A single spec violation. */
export interface ValidationError {
  /** The field that failed validation (e.g. "name", "description"). */
  readonly field: string;
  /** Human-readable explanation. */
  readonly message: string;
  /** The offending value, when available (for echoing in error logs). */
  readonly offendingValue?: string;
}

/** Discriminated-union result for QB#3 honesty. */
export type ValidationResult =
  | { readonly ok: true; readonly normalized: NormalizedFrontmatter }
  | { readonly ok: false; readonly errors: readonly ValidationError[] };

/** Spec-shaped frontmatter after validation. */
export interface NormalizedFrontmatter {
  readonly name: string;
  readonly description: string;
  readonly license?: string;
  readonly compatibility?: string;
  readonly metadata?: Readonly<Record<string, string>>;
  readonly allowedTools?: readonly string[];
}

// ── Constants ───────────────────────────────────────────────

export const SPEC_VERSION = "1";
export const MAX_NAME_LENGTH = 64;
export const MAX_DESCRIPTION_LENGTH = 1024;
export const MAX_COMPATIBILITY_LENGTH = 500;

/**
 * Spec name regex.
 *   - 1 to 64 chars
 *   - First and last chars: [a-z0-9]
 *   - Middle chars: [a-z0-9-]
 *   - No consecutive hyphens
 *
 * Implemented as a separate "no `--` substring" check on top of a
 * permissive regex because JS regex lookbehind is widely supported but
 * negative lookahead is clearer here.
 */
const NAME_REGEX = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

// ── Validation primitives ───────────────────────────────────

function checkString(value: unknown, field: string): string | ValidationError {
  if (typeof value !== "string") {
    return {
      field,
      message: `${field} must be a string, got ${typeof value}`,
      offendingValue: stringifySafe(value),
    };
  }
  return value;
}

function stringifySafe(value: unknown): string {
  if (value === undefined) return "undefined";
  if (value === null) return "null";
  try {
    const s = typeof value === "string" ? value : JSON.stringify(value);
    return s.length > 80 ? `${s.slice(0, 77)}...` : s;
  } catch {
    return String(value);
  }
}

function validateName(
  value: unknown,
): { ok: true; name: string } | { ok: false; error: ValidationError } {
  const checked = checkString(value, "name");
  if (typeof checked !== "string") return { ok: false, error: checked };
  if (checked.length === 0) {
    return {
      ok: false,
      error: { field: "name", message: "name must not be empty" },
    };
  }
  if (checked.length > MAX_NAME_LENGTH) {
    return {
      ok: false,
      error: {
        field: "name",
        message: `name length ${checked.length} exceeds max ${MAX_NAME_LENGTH}`,
        offendingValue: checked,
      },
    };
  }
  if (!NAME_REGEX.test(checked)) {
    return {
      ok: false,
      error: {
        field: "name",
        message:
          "name must contain only lowercase letters, digits, and hyphens; " +
          "must not start or end with a hyphen",
        offendingValue: checked,
      },
    };
  }
  if (checked.includes("--")) {
    return {
      ok: false,
      error: {
        field: "name",
        message: "name must not contain consecutive hyphens",
        offendingValue: checked,
      },
    };
  }
  return { ok: true, name: checked };
}

function validateDescription(
  value: unknown,
): { ok: true; description: string } | { ok: false; error: ValidationError } {
  const checked = checkString(value, "description");
  if (typeof checked !== "string") return { ok: false, error: checked };
  if (checked.trim().length === 0) {
    return {
      ok: false,
      error: { field: "description", message: "description must not be empty" },
    };
  }
  if (checked.length > MAX_DESCRIPTION_LENGTH) {
    return {
      ok: false,
      error: {
        field: "description",
        message: `description length ${checked.length} exceeds max ${MAX_DESCRIPTION_LENGTH}`,
      },
    };
  }
  return { ok: true, description: checked };
}

function validateCompatibility(
  value: unknown,
): { ok: true; compatibility: string | undefined } | { ok: false; error: ValidationError } {
  if (value === undefined || value === null) return { ok: true, compatibility: undefined };
  const checked = checkString(value, "compatibility");
  if (typeof checked !== "string") return { ok: false, error: checked };
  if (checked.length === 0) {
    return {
      ok: false,
      error: {
        field: "compatibility",
        message: "compatibility, when present, must be non-empty",
      },
    };
  }
  if (checked.length > MAX_COMPATIBILITY_LENGTH) {
    return {
      ok: false,
      error: {
        field: "compatibility",
        message: `compatibility length ${checked.length} exceeds max ${MAX_COMPATIBILITY_LENGTH}`,
      },
    };
  }
  return { ok: true, compatibility: checked };
}

function validateLicense(
  value: unknown,
): { ok: true; license: string | undefined } | { ok: false; error: ValidationError } {
  if (value === undefined || value === null) return { ok: true, license: undefined };
  const checked = checkString(value, "license");
  if (typeof checked !== "string") return { ok: false, error: checked };
  return { ok: true, license: checked };
}

function validateMetadata(
  value: unknown,
):
  | { ok: true; metadata: Record<string, string> | undefined }
  | { ok: false; error: ValidationError } {
  if (value === undefined || value === null) return { ok: true, metadata: undefined };
  if (typeof value !== "object" || Array.isArray(value)) {
    return {
      ok: false,
      error: {
        field: "metadata",
        message: "metadata must be a string→string map",
        offendingValue: stringifySafe(value),
      },
    };
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (typeof v !== "string") {
      return {
        ok: false,
        error: {
          field: `metadata.${k}`,
          message: `metadata values must be strings, got ${typeof v}`,
          offendingValue: stringifySafe(v),
        },
      };
    }
    out[k] = v;
  }
  return { ok: true, metadata: out };
}

function validateAllowedTools(
  value: unknown,
):
  | { ok: true; allowedTools: readonly string[] | undefined }
  | { ok: false; error: ValidationError } {
  if (value === undefined || value === null) return { ok: true, allowedTools: undefined };
  // Spec says "space-separated string". Accept either a string or an
  // array of strings to be lenient with YAML conventions, but reject
  // anything else.
  if (typeof value === "string") {
    const tokens = value
      .split(/\s+/)
      .map((t) => t.trim())
      .filter((t) => t.length > 0);
    return { ok: true, allowedTools: tokens };
  }
  if (Array.isArray(value)) {
    const tokens: string[] = [];
    for (const item of value) {
      if (typeof item !== "string") {
        return {
          ok: false,
          error: {
            field: "allowed-tools",
            message: "allowed-tools array entries must be strings",
            offendingValue: stringifySafe(item),
          },
        };
      }
      const trimmed = item.trim();
      if (trimmed.length > 0) tokens.push(trimmed);
    }
    return { ok: true, allowedTools: tokens };
  }
  return {
    ok: false,
    error: {
      field: "allowed-tools",
      message: "allowed-tools must be a space-separated string or an array of strings",
      offendingValue: stringifySafe(value),
    },
  };
}

// ── Public API ──────────────────────────────────────────────

/**
 * Validate frontmatter against the v1 Agent Skills spec.
 *
 * Pure function. Never throws. Returns a discriminated union: on success
 * the caller can use the normalized shape; on failure the errors array
 * lists every violation (the validator does not short-circuit so the
 * caller sees all problems at once).
 */
export function validateSkillFrontmatter(
  frontmatter: SkillFrontmatterInput,
  context: ValidationContext = {},
): ValidationResult {
  const errors: ValidationError[] = [];

  const nameResult = validateName(frontmatter.name);
  let name = "";
  if (!nameResult.ok) {
    errors.push(nameResult.error);
  } else {
    name = nameResult.name;
    if (context.parentDirectoryName !== undefined && context.parentDirectoryName !== name) {
      errors.push({
        field: "name",
        message: `name "${name}" does not match parent directory "${context.parentDirectoryName}"`,
        offendingValue: name,
      });
    }
  }

  const descriptionResult = validateDescription(frontmatter.description);
  let description = "";
  if (!descriptionResult.ok) {
    errors.push(descriptionResult.error);
  } else {
    description = descriptionResult.description;
  }

  const compatibilityResult = validateCompatibility(frontmatter.compatibility);
  let compatibility: string | undefined;
  if (!compatibilityResult.ok) {
    errors.push(compatibilityResult.error);
  } else {
    compatibility = compatibilityResult.compatibility;
  }

  const licenseResult = validateLicense(frontmatter.license);
  let license: string | undefined;
  if (!licenseResult.ok) {
    errors.push(licenseResult.error);
  } else {
    license = licenseResult.license;
  }

  const metadataResult = validateMetadata(frontmatter.metadata);
  let metadata: Record<string, string> | undefined;
  if (!metadataResult.ok) {
    errors.push(metadataResult.error);
  } else {
    metadata = metadataResult.metadata;
  }

  const allowedToolsResult = validateAllowedTools(frontmatter["allowed-tools"]);
  let allowedTools: readonly string[] | undefined;
  if (!allowedToolsResult.ok) {
    errors.push(allowedToolsResult.error);
  } else {
    allowedTools = allowedToolsResult.allowedTools;
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  const normalized: NormalizedFrontmatter = {
    name,
    description,
    ...(license !== undefined ? { license } : {}),
    ...(compatibility !== undefined ? { compatibility } : {}),
    ...(metadata !== undefined ? { metadata } : {}),
    ...(allowedTools !== undefined ? { allowedTools } : {}),
  };
  return { ok: true, normalized };
}

/**
 * Convenience: format a list of errors as a multi-line string suitable
 * for logging. Honest stub — returns empty string on empty input.
 */
export function formatValidationErrors(errors: readonly ValidationError[]): string {
  if (errors.length === 0) return "";
  return errors
    .map((e) => {
      const tail = e.offendingValue !== undefined ? ` (got: ${e.offendingValue})` : "";
      return `  - ${e.field}: ${e.message}${tail}`;
    })
    .join("\n");
}

/**
 * Check whether a string is a spec-valid skill name without producing
 * full diagnostics. Useful for tab-completion or input filtering.
 */
export function isValidSkillName(name: string): boolean {
  return validateName(name).ok;
}
