/**
 * WOTANN Plugin Manifest Loader (Stage 1) — Hermes Gap 7.
 *
 * Pure parser + filesystem discovery for `plugin.yaml` files. This file
 * intentionally does NOT integrate with `src/marketplace/` — that wiring
 * is Stage 2.
 *
 * Pattern reference: research/hermes-agent/plugins/memory/{honcho,mem0,
 * byterover}/plugin.yaml (each plugin directory contains a single
 * `plugin.yaml` at its root).
 *
 * Guarantees:
 *   - `parsePluginManifest` never throws; invalid input returns
 *     `{ ok: false, errors: [...] }`.
 *   - `discoverPlugins` walks one level deep, surfaces every
 *     `plugin.yaml` it finds, and reports per-plugin errors instead of
 *     short-circuiting the whole scan.
 *   - Unknown top-level fields are accepted (forward-compatible) — they
 *     are NOT errors. The current implementation simply ignores them
 *     during validation.
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { parse as parseYaml } from "yaml";

export const PLUGIN_KINDS = ["memory", "tool", "provider", "skill", "channel"] as const;
export type PluginKind = (typeof PLUGIN_KINDS)[number];

const PLUGIN_NAME_RE = /^[a-z0-9-]+$/;
// Simple semver: MAJOR.MINOR.PATCH with optional pre-release identifier.
// Build metadata (`+...`) is intentionally not supported in v1 — keep the
// validator deterministic and reject anything we cannot round-trip.
const SEMVER_RE = /^\d+\.\d+\.\d+(-[a-zA-Z0-9.-]+)?$/;

export interface PluginManifest {
  readonly name: string;
  readonly version: string;
  readonly kind: PluginKind;
  readonly entry: string;
  readonly description?: string;
  readonly capabilities?: readonly string[];
  readonly author?: string;
  readonly license?: string;
  readonly homepage?: string;
}

export interface ManifestParseResult {
  readonly ok: boolean;
  readonly manifest?: PluginManifest;
  readonly errors?: readonly string[];
}

export interface DiscoveredPlugin {
  readonly dir: string;
  readonly manifest: PluginManifest | null;
  readonly errors: readonly string[];
}

/**
 * Pure parser. Accepts raw YAML text and returns a typed result.
 * Never throws — YAML syntax errors are returned in `errors`.
 */
export function parsePluginManifest(yamlContent: string): ManifestParseResult {
  if (typeof yamlContent !== "string") {
    return { ok: false, errors: ["manifest input must be a string"] };
  }

  const trimmed = yamlContent.trim();
  if (trimmed.length === 0) {
    return { ok: false, errors: ["manifest is empty"] };
  }

  let raw: unknown;
  try {
    raw = parseYaml(yamlContent);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, errors: [`yaml parse error: ${message}`] };
  }

  if (raw === null || raw === undefined) {
    return { ok: false, errors: ["manifest parsed to null/undefined"] };
  }

  if (typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, errors: ["manifest root must be a mapping"] };
  }

  return validateManifestObject(raw as Record<string, unknown>);
}

function validateManifestObject(raw: Record<string, unknown>): ManifestParseResult {
  const errors: string[] = [];

  const name = validateString(raw, "name", errors, { required: true, pattern: PLUGIN_NAME_RE });
  const version = validateString(raw, "version", errors, { required: true, pattern: SEMVER_RE });
  const kind = validateKind(raw, errors);
  const entry = validateString(raw, "entry", errors, { required: true, nonEmpty: true });

  const description = validateString(raw, "description", errors, {});
  const author = validateString(raw, "author", errors, {});
  const license = validateString(raw, "license", errors, {});
  const homepage = validateString(raw, "homepage", errors, {});
  const capabilities = validateStringArray(raw, "capabilities", errors);

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  if (name === undefined || version === undefined || kind === undefined || entry === undefined) {
    // Defensive: required fields passed pattern checks above so they
    // should be defined here. If they aren't, surface a clear message
    // instead of silently fabricating a manifest.
    return { ok: false, errors: ["internal validator error — required field missing"] };
  }

  const manifest: PluginManifest = {
    name,
    version,
    kind,
    entry,
    ...(description !== undefined ? { description } : {}),
    ...(author !== undefined ? { author } : {}),
    ...(license !== undefined ? { license } : {}),
    ...(homepage !== undefined ? { homepage } : {}),
    ...(capabilities !== undefined ? { capabilities } : {}),
  };

  return { ok: true, manifest };
}

interface StringFieldOptions {
  readonly required?: boolean;
  readonly nonEmpty?: boolean;
  readonly pattern?: RegExp;
}

function validateString(
  raw: Record<string, unknown>,
  field: string,
  errors: string[],
  opts: StringFieldOptions,
): string | undefined {
  const value = raw[field];
  if (value === undefined || value === null) {
    if (opts.required) {
      errors.push(`${field} is required`);
    }
    return undefined;
  }

  if (typeof value !== "string") {
    errors.push(`${field} must be a string (got ${typeOf(value)})`);
    return undefined;
  }

  if (opts.nonEmpty && value.trim().length === 0) {
    errors.push(`${field} must not be empty`);
    return undefined;
  }

  if (opts.pattern && !opts.pattern.test(value)) {
    errors.push(`${field} value "${value}" is invalid`);
    return undefined;
  }

  return value;
}

function validateKind(raw: Record<string, unknown>, errors: string[]): PluginKind | undefined {
  const value = raw.kind;
  if (value === undefined || value === null) {
    errors.push("kind is required");
    return undefined;
  }
  if (typeof value !== "string") {
    errors.push(`kind must be a string (got ${typeOf(value)})`);
    return undefined;
  }
  if (!isPluginKind(value)) {
    errors.push(`kind must be one of ${PLUGIN_KINDS.join(", ")} (got "${value}")`);
    return undefined;
  }
  return value;
}

function isPluginKind(value: string): value is PluginKind {
  return (PLUGIN_KINDS as readonly string[]).includes(value);
}

function validateStringArray(
  raw: Record<string, unknown>,
  field: string,
  errors: string[],
): readonly string[] | undefined {
  const value = raw[field];
  if (value === undefined || value === null) {
    return undefined;
  }
  if (!Array.isArray(value)) {
    errors.push(`${field} must be an array of strings (got ${typeOf(value)})`);
    return undefined;
  }
  const out: string[] = [];
  for (let i = 0; i < value.length; i++) {
    const item = value[i];
    if (typeof item !== "string") {
      errors.push(`${field}[${i}] must be a string (got ${typeOf(item)})`);
      return undefined;
    }
    out.push(item);
  }
  return Object.freeze(out);
}

function typeOf(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

/**
 * Walk `rootDir` one level deep. For every subdirectory containing
 * `plugin.yaml`, parse it and surface the result. Directories without a
 * manifest are skipped. The scan never throws — filesystem errors for
 * individual entries are reported in the returned record.
 */
export function discoverPlugins(rootDir: string): readonly DiscoveredPlugin[] {
  if (typeof rootDir !== "string" || rootDir.length === 0) {
    return [];
  }
  if (!existsSync(rootDir)) {
    return [];
  }

  let entries: string[];
  try {
    entries = readdirSync(rootDir);
  } catch {
    return [];
  }

  const results: DiscoveredPlugin[] = [];
  for (const entry of entries.sort()) {
    const candidateDir = join(rootDir, entry);

    let isDir = false;
    try {
      isDir = statSync(candidateDir).isDirectory();
    } catch {
      continue;
    }
    if (!isDir) continue;

    const manifestPath = join(candidateDir, "plugin.yaml");
    if (!existsSync(manifestPath)) continue;

    let content: string;
    try {
      content = readFileSync(manifestPath, "utf8");
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      results.push({
        dir: candidateDir,
        manifest: null,
        errors: [`read error: ${message}`],
      });
      continue;
    }

    const parsed = parsePluginManifest(content);
    if (parsed.ok && parsed.manifest) {
      results.push({
        dir: candidateDir,
        manifest: parsed.manifest,
        errors: [],
      });
    } else {
      results.push({
        dir: candidateDir,
        manifest: null,
        errors: parsed.errors ?? ["unknown parse error"],
      });
    }
  }

  return Object.freeze(results);
}
