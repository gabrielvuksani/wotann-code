/**
 * n8n-style workflow templates.
 *
 * A WOTANN workflow is a directed acyclic graph of nodes. Each node
 * runs a real WOTANN tool (skill / channel send / connector read).
 * The runner is intentionally NOT in this module — that's the
 * orchestrator's job. This module owns the SCHEMA, validation, and
 * the bundled JSON templates ship-readable from disk.
 *
 * Schema is a strict subset of n8n's workflow JSON: enough to express
 * trigger -> tool-chain -> output, without dragging the entire n8n
 * runtime in.
 *
 * Files in `./templates/` are the canonical source of truth — the
 * loader uses fs.readdir so adding a JSON adds a template with no
 * code change.
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// ── Schema ──────────────────────────────────────────────────────

export type TriggerKind =
  | { readonly kind: "cron"; readonly cron: string }
  | { readonly kind: "webhook"; readonly path: string }
  | { readonly kind: "channel"; readonly channel: string }
  | { readonly kind: "manual" };

export interface NodeRef {
  readonly id: string;
  readonly tool: string; // WOTANN tool name (e.g. "skills.daily-summary")
  readonly inputs: Readonly<Record<string, unknown>>;
  readonly next?: readonly string[]; // ids of successor nodes
}

export interface WorkflowTemplate {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly trigger: TriggerKind;
  readonly nodes: readonly NodeRef[];
  readonly tags: readonly string[];
}

export type ValidationResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly errors: readonly string[] };

// ── Loader ──────────────────────────────────────────────────────

const moduleDir = dirname(fileURLToPath(import.meta.url));
const DEFAULT_TEMPLATE_DIR = resolve(moduleDir, "./templates");

/**
 * Load all templates from a directory. Honest failure: returns
 * what loaded successfully + collects per-file errors instead of
 * throwing on the first bad JSON.
 */
export function loadTemplates(dir: string = DEFAULT_TEMPLATE_DIR): {
  readonly templates: readonly WorkflowTemplate[];
  readonly errors: readonly string[];
} {
  const errors: string[] = [];
  const templates: WorkflowTemplate[] = [];
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch (err) {
    return { templates: [], errors: [`readdir failed: ${(err as Error).message}`] };
  }
  for (const entry of entries) {
    if (!entry.endsWith(".json")) continue;
    const full = join(dir, entry);
    try {
      const stat = statSync(full);
      if (!stat.isFile()) continue;
      const raw = readFileSync(full, "utf8");
      const parsed: unknown = JSON.parse(raw);
      const validated = validateTemplate(parsed);
      if (!validated.ok) {
        errors.push(`${entry}: ${validated.errors.join("; ")}`);
        continue;
      }
      templates.push(parsed as WorkflowTemplate);
    } catch (err) {
      errors.push(`${entry}: ${(err as Error).message}`);
    }
  }
  return { templates: Object.freeze(templates), errors: Object.freeze(errors) };
}

/** Find a single template by id from the default templates dir. */
export function findTemplate(id: string, dir?: string): WorkflowTemplate | undefined {
  return loadTemplates(dir).templates.find((t) => t.id === id);
}

// ── Validation ─────────────────────────────────────────────────

export function validateTemplate(value: unknown): ValidationResult {
  const errors: string[] = [];
  if (!isObject(value)) {
    return { ok: false, errors: ["root is not an object"] };
  }
  expectString(value, "id", errors);
  expectString(value, "name", errors);
  expectString(value, "description", errors);
  if (!isObject(value["trigger"])) {
    errors.push("trigger missing or not an object");
  } else {
    validateTrigger(value["trigger"], errors);
  }
  if (!Array.isArray(value["nodes"])) {
    errors.push("nodes missing or not an array");
  } else {
    if (value["nodes"].length === 0) errors.push("nodes is empty");
    const nodeIds = new Set<string>();
    for (let i = 0; i < value["nodes"].length; i += 1) {
      validateNode(value["nodes"][i], i, nodeIds, errors);
    }
    validateNodeRefs(value["nodes"] as readonly unknown[], nodeIds, errors);
  }
  if (!Array.isArray(value["tags"])) errors.push("tags missing or not an array");
  return errors.length === 0 ? { ok: true } : { ok: false, errors: Object.freeze(errors) };
}

function validateTrigger(value: unknown, errors: string[]): void {
  if (!isObject(value)) return;
  const kind = value["kind"];
  if (kind === "cron") {
    expectString(value, "cron", errors);
  } else if (kind === "webhook") {
    expectString(value, "path", errors);
  } else if (kind === "channel") {
    expectString(value, "channel", errors);
  } else if (kind === "manual") {
    // no-op
  } else {
    errors.push(`trigger.kind invalid: ${String(kind)}`);
  }
}

function validateNode(value: unknown, idx: number, ids: Set<string>, errors: string[]): void {
  if (!isObject(value)) {
    errors.push(`nodes[${idx}] not an object`);
    return;
  }
  const id = value["id"];
  if (typeof id !== "string" || id.length === 0) {
    errors.push(`nodes[${idx}].id missing`);
  } else if (ids.has(id)) {
    errors.push(`nodes[${idx}].id duplicate: ${id}`);
  } else {
    ids.add(id);
  }
  expectString(value, "tool", errors);
  if (!isObject(value["inputs"])) errors.push(`nodes[${idx}].inputs not an object`);
}

function validateNodeRefs(
  nodes: readonly unknown[],
  ids: ReadonlySet<string>,
  errors: string[],
): void {
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (!isObject(node)) continue;
    const next = node["next"];
    if (next === undefined) continue;
    if (!Array.isArray(next)) {
      errors.push(`nodes[${i}].next not an array`);
      continue;
    }
    for (let j = 0; j < next.length; j += 1) {
      const ref = next[j];
      if (typeof ref !== "string" || !ids.has(ref)) {
        errors.push(`nodes[${i}].next[${j}] references unknown node ${String(ref)}`);
      }
    }
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function expectString(obj: Record<string, unknown>, key: string, errors: string[]): void {
  if (typeof obj[key] !== "string" || (obj[key] as string).length === 0) {
    errors.push(`${key} missing or not a non-empty string`);
  }
}
