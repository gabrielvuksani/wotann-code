/**
 * agent-mode — Plan / Act / Auto toggle (Cline-inspired).
 *
 * Cline's defining UX is the Plan↔Act toggle: in Plan mode the agent
 * is restricted to read-only inspection and may not edit files or run
 * shell commands; the user reviews the plan before flipping to Act
 * mode. `auto` is the harness extension — it allows everything but
 * routes destructive or ambiguous actions through review.
 *
 * Pure module: gating is a single pure function over an action label
 * and the current mode. Callers (cli, daemon, tools) consult
 * `gateActionByMode` before dispatching a tool.
 */

// ── Public types ────────────────────────────────────────────

export type AgentMode = "plan" | "act" | "auto";

/** Decision returned by the gate. */
export type GateDecision = "allow" | "review" | "block";

// ── Read-only / write classification ─────────────────────

/**
 * Tools that read but never modify state. Plan mode allows these. Names
 * are matched as exact strings — the registry of WOTANN tool names is
 * stable so this is intentional.
 */
const READ_ONLY_TOOLS: ReadonlySet<string> = new Set<string>([
  "Read",
  "Grep",
  "Glob",
  "List",
  "ListDir",
  "WebFetch",
  "WebSearch",
  "Outline",
  "Inspect",
  "ToolSearch",
]);

/**
 * Tools that mutate filesystem / shell / network beyond a fetch. These
 * are blocked in plan mode, allowed in act, and reviewed in auto unless
 * pre-classified safe by the caller.
 */
const WRITE_TOOLS: ReadonlySet<string> = new Set<string>([
  "Edit",
  "Write",
  "Bash",
  "Run",
  "Apply",
  "Commit",
  "Push",
  "Delete",
  "Exec",
]);

// ── Pure gate ─────────────────────────────────────────

/**
 * Decide whether `action` may run under `mode`.
 *
 *   plan -> only READ_ONLY_TOOLS allowed; everything else BLOCKED.
 *   act  -> everything allowed.
 *   auto -> read-only tools allowed, write tools routed to REVIEW,
 *            unknown tools (not in either set) routed to REVIEW so
 *            the caller can prompt the user once.
 *
 * Unknown action names in PLAN mode also block (defensive default —
 * we don't fall through to allow when we don't know the tool).
 */
export function gateActionByMode(action: string, mode: AgentMode): GateDecision {
  const isRead = READ_ONLY_TOOLS.has(action);
  const isWrite = WRITE_TOOLS.has(action);

  if (mode === "plan") {
    return isRead ? "allow" : "block";
  }
  if (mode === "act") {
    return "allow";
  }
  // mode === "auto"
  if (isRead) return "allow";
  if (isWrite) return "review";
  return "review";
}

// ── Test-only inspectors ─────────────────────────────────

export function _readOnlyToolsForTesting(): ReadonlySet<string> {
  return READ_ONLY_TOOLS;
}

export function _writeToolsForTesting(): ReadonlySet<string> {
  return WRITE_TOOLS;
}
