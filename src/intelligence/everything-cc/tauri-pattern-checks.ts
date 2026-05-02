/**
 * Tauri-pattern checks — port of opcode
 * (https://github.com/winfunc/opcode) Tauri-Claude-Code-GUI checks.
 *
 * WHAT
 *   Pure helpers that inspect a Tauri-app structure (cmd registration,
 *   sidecar setup, IPC schema) and return advisory findings. The
 *   functions accept structural inputs — not filesystem paths — so they
 *   are easy to test and re-use from any caller (CLI, Tauri inspector,
 *   audit harness).
 *
 * WHY
 *   Tauri apps regress in predictable ways: a Rust cmd is added but
 *   never registered in `invoke_handler!`, or the IPC schema diverges
 *   from the front-end TS types. Centralizing the structural checks
 *   here means a future audit can run them against any Tauri project.
 *
 * QUALITY BARS
 *   QB #6  honest output — every finding includes a severity and a
 *          reason; no silent failure paths.
 *   QB #7  zero module-level state.
 *   QB #13 no env reads.
 */

// ── Types ─────────────────────────────────────────────────

export type Severity = "info" | "warning" | "error";

export interface TauriFinding {
  readonly severity: Severity;
  readonly area: "cmd" | "sidecar" | "ipc" | "structure";
  readonly message: string;
  /** Optional symbol name the finding refers to. */
  readonly symbol?: string;
}

/** What the audit looks at. All fields are caller-supplied. */
export interface TauriAuditInput {
  /** Names of Rust cmds defined via `#[tauri::command]`. */
  readonly definedCmds: readonly string[];
  /** Names of cmds registered in `invoke_handler![]`. */
  readonly registeredCmds: readonly string[];
  /** Front-end TS files that call `invoke("...")`. */
  readonly invokedCmds: readonly string[];
  /** Sidecars declared in `tauri.conf.json` (paths or bin names). */
  readonly declaredSidecars: readonly string[];
  /** Sidecars actually shipped (file names found in resources). */
  readonly shippedSidecars: readonly string[];
  /** IPC schema keys defined in TS. */
  readonly tsIpcKeys: readonly string[];
  /** IPC schema keys defined in Rust. */
  readonly rustIpcKeys: readonly string[];
}

// ── Checks ────────────────────────────────────────────────

/** Cmds defined in Rust but never registered are dead code. */
export function findUnregisteredCmds(input: TauriAuditInput): readonly TauriFinding[] {
  const registered = new Set(input.registeredCmds);
  return input.definedCmds
    .filter((c) => !registered.has(c))
    .map((c) => ({
      severity: "error" as const,
      area: "cmd" as const,
      message: `Cmd defined but not registered: ${c}`,
      symbol: c,
    }));
}

/** Cmds invoked from TS but never defined in Rust are runtime crashes. */
export function findMissingCmds(input: TauriAuditInput): readonly TauriFinding[] {
  const defined = new Set(input.definedCmds);
  return input.invokedCmds
    .filter((c) => !defined.has(c))
    .map((c) => ({
      severity: "error" as const,
      area: "cmd" as const,
      message: `Cmd invoked from TS but not defined in Rust: ${c}`,
      symbol: c,
    }));
}

/** Cmds defined and registered but never invoked are orphaned. */
export function findOrphanCmds(input: TauriAuditInput): readonly TauriFinding[] {
  const invoked = new Set(input.invokedCmds);
  return input.definedCmds
    .filter((c) => !invoked.has(c))
    .map((c) => ({
      severity: "warning" as const,
      area: "cmd" as const,
      message: `Cmd defined+registered but never invoked: ${c}`,
      symbol: c,
    }));
}

/** Sidecars declared in tauri.conf.json must be shipped. */
export function findMissingSidecars(input: TauriAuditInput): readonly TauriFinding[] {
  const shipped = new Set(input.shippedSidecars);
  return input.declaredSidecars
    .filter((s) => !shipped.has(s))
    .map((s) => ({
      severity: "error" as const,
      area: "sidecar" as const,
      message: `Sidecar declared but not shipped: ${s}`,
      symbol: s,
    }));
}

/** IPC schema keys must match across TS and Rust. */
export function findIpcDrift(input: TauriAuditInput): readonly TauriFinding[] {
  const tsSet = new Set(input.tsIpcKeys);
  const rustSet = new Set(input.rustIpcKeys);
  const inTsOnly = input.tsIpcKeys.filter((k) => !rustSet.has(k));
  const inRustOnly = input.rustIpcKeys.filter((k) => !tsSet.has(k));
  return [
    ...inTsOnly.map((k) => ({
      severity: "warning" as const,
      area: "ipc" as const,
      message: `IPC key in TS but not Rust: ${k}`,
      symbol: k,
    })),
    ...inRustOnly.map((k) => ({
      severity: "warning" as const,
      area: "ipc" as const,
      message: `IPC key in Rust but not TS: ${k}`,
      symbol: k,
    })),
  ];
}

/** Run all checks and return a combined report. */
export function auditTauriApp(input: TauriAuditInput): readonly TauriFinding[] {
  return [
    ...findUnregisteredCmds(input),
    ...findMissingCmds(input),
    ...findOrphanCmds(input),
    ...findMissingSidecars(input),
    ...findIpcDrift(input),
  ];
}
