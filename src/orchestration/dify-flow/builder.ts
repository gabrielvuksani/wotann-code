/**
 * Dify-style app builder —
 * inspired by https://github.com/langgenius/dify (LLMOps platform).
 *
 * WHAT
 *   Typed, immutable shape for a Dify "app": a list of nodes (LLM,
 *   knowledge-retrieval, classifier, code, http-request, end), a
 *   variable scope, and prompt templates. Provides STRUCTURAL
 *   validation only — no runtime execution.
 *
 * WHY
 *   Dify is the most-cloned LLMOps platform on GitHub; users export
 *   apps as JSON and want WOTANN to consume them. This module is the
 *   typed shape + validator. Distinct from src/orchestration/coze-flow
 *   (different node taxonomy, different field names).
 *
 * QUALITY BARS
 *   QB #6  honest validation — `validateApp` never throws on bad input.
 *   QB #7  zero module-level state.
 */

// ── Types ─────────────────────────────────────────────────

export type DifyNodeKind =
  | "start"
  | "end"
  | "llm"
  | "knowledge-retrieval"
  | "classifier"
  | "code"
  | "http-request"
  | "template-transform";

export type DifyVarType = "string" | "number" | "boolean" | "file" | "array";

export interface DifyVariable {
  readonly name: string;
  readonly type: DifyVarType;
  readonly required: boolean;
  readonly defaultValue?: string;
}

export interface DifyNode {
  readonly id: string;
  readonly kind: DifyNodeKind;
  readonly title: string;
  /** Free-form node config; not validated semantically. */
  readonly config: Readonly<Record<string, unknown>>;
}

export interface DifyPromptTemplate {
  readonly id: string;
  readonly role: "system" | "user" | "assistant";
  readonly text: string;
}

export interface DifyApp {
  readonly id: string;
  readonly name: string;
  readonly nodes: readonly DifyNode[];
  readonly variables: readonly DifyVariable[];
  readonly prompts: readonly DifyPromptTemplate[];
}

// ── Validation ────────────────────────────────────────────

export interface AppIssue {
  readonly severity: "error" | "warning";
  readonly message: string;
  readonly nodeId?: string;
}

export interface AppReport {
  readonly ok: boolean;
  readonly issues: readonly AppIssue[];
}

/**
 * Validate the structure of a Dify app document. Confirms that ids are
 * unique, exactly one start + at least one end node exist, variable
 * names are unique, prompt-template variable references resolve, and
 * file-type variables aren't referenced inside text prompts.
 */
export function validateApp(app: DifyApp): AppReport {
  const issues: AppIssue[] = [];

  if (typeof app.id !== "string" || app.id.length === 0) {
    issues.push({ severity: "error", message: "App id must be a non-empty string" });
  }
  if (typeof app.name !== "string" || app.name.length === 0) {
    issues.push({ severity: "error", message: "App name must be a non-empty string" });
  }

  // Node uniqueness + start/end discipline
  const nodeIds = new Set<string>();
  let starts = 0;
  let ends = 0;
  for (const n of app.nodes) {
    if (nodeIds.has(n.id)) {
      issues.push({
        severity: "error",
        message: `Duplicate node id: ${n.id}`,
        nodeId: n.id,
      });
    } else {
      nodeIds.add(n.id);
    }
    if (n.kind === "start") starts++;
    if (n.kind === "end") ends++;
  }
  if (starts !== 1) {
    issues.push({
      severity: "error",
      message: `Expected exactly 1 start node, got ${starts}`,
    });
  }
  if (ends === 0) {
    issues.push({ severity: "error", message: "App must have at least one end node" });
  }

  // Variable uniqueness + type sanity
  const varTypes = new Map<string, DifyVarType>();
  for (const v of app.variables) {
    if (varTypes.has(v.name)) {
      issues.push({ severity: "error", message: `Duplicate variable name: ${v.name}` });
    } else {
      varTypes.set(v.name, v.type);
    }
    if (v.required && v.defaultValue !== undefined) {
      issues.push({
        severity: "warning",
        message: `Variable ${v.name} is required AND has defaultValue — required wins`,
      });
    }
  }

  // Prompt template variable refs
  const promptIds = new Set<string>();
  for (const p of app.prompts) {
    if (promptIds.has(p.id)) {
      issues.push({ severity: "error", message: `Duplicate prompt id: ${p.id}` });
    } else {
      promptIds.add(p.id);
    }
    const refs = collectRefs(p.text);
    for (const ref of refs) {
      const t = varTypes.get(ref);
      if (t === undefined) {
        issues.push({
          severity: "error",
          message: `Prompt ${p.id} references unknown variable {{${ref}}}`,
        });
      } else if (t === "file") {
        issues.push({
          severity: "error",
          message: `Prompt ${p.id} references file-typed variable {{${ref}}} in text`,
        });
      }
    }
  }

  const hasErrors = issues.some((i) => i.severity === "error");
  return { ok: !hasErrors, issues };
}

// ── Internals ─────────────────────────────────────────────

/**
 * Collect `{{varName}}` references from a template string. Uses
 * String.prototype.matchAll (iterator) to avoid regex statefulness.
 */
function collectRefs(text: string): readonly string[] {
  if (typeof text !== "string" || text.length === 0) return [];
  const re = /\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g;
  const out: string[] = [];
  for (const m of text.matchAll(re)) {
    if (m[1] !== undefined) out.push(m[1]);
  }
  return out;
}
