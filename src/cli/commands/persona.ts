/**
 * `wotann persona` — inspect + switch agent personas.
 *
 * Pure handler — returns structured `lines` for the shell to print.
 * No process.exit, no chalk, no console.* inside this module so it's
 * straightforward to unit-test.
 *
 * Actions:
 *   list                 List all personas in `.wotann/personas/`
 *   show <name>          Print the YAML-derived persona profile
 *   active               Print the currently-active persona (from
 *                        `.wotann/active-persona`)
 *   switch <name>        Set the active persona (writes to
 *                        `.wotann/active-persona`). Subsequent
 *                        `wotann run` invocations pick this up via
 *                        `getActivePersonaName(wotannDir)`.
 *   init                 Scaffold a `default.yaml` persona under
 *                        `.wotann/personas/` so the user can start
 *                        editing immediately.
 *
 * QB #6 honest failures: every error is surfaced verbatim as
 * `{ success: false, error: ... }` — never silently swallowed.
 * QB #11 scope-bounded: writes only under `.wotann/`.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PersonaManager, type PersonaConfig } from "../../identity/persona.js";

export type PersonaAction = "list" | "show" | "active" | "switch" | "init";

export interface PersonaCommandOptions {
  readonly action: PersonaAction;
  readonly name?: string;
  readonly wotannDir: string;
}

export interface PersonaCommandResult {
  readonly success: boolean;
  readonly lines: readonly string[];
  readonly error?: string;
}

const ACTIVE_PERSONA_FILE = "active-persona";

/**
 * Read the currently-active persona name from `<wotannDir>/active-persona`.
 * Returns null when the file is missing or empty.
 */
export function getActivePersonaName(wotannDir: string): string | null {
  const path = join(wotannDir, ACTIVE_PERSONA_FILE);
  if (!existsSync(path)) return null;
  try {
    const name = readFileSync(path, "utf-8").trim();
    return name.length > 0 ? name : null;
  } catch {
    return null;
  }
}

/**
 * Write the active persona name to `<wotannDir>/active-persona`.
 * Creates the directory if necessary.
 */
function setActivePersonaName(wotannDir: string, name: string): void {
  if (!existsSync(wotannDir)) {
    mkdirSync(wotannDir, { recursive: true });
  }
  writeFileSync(join(wotannDir, ACTIVE_PERSONA_FILE), `${name}\n`, "utf-8");
}

function describePersona(config: PersonaConfig): readonly string[] {
  const lines: string[] = [];
  lines.push(`name: ${config.name}`);
  lines.push(`description: ${config.description}`);
  lines.push(`priorities:`);
  for (const p of config.priorities) lines.push(`  - ${p}`);
  lines.push(`communication:`);
  for (const c of config.communication) lines.push(`  - ${c}`);
  if (config.decisionFramework) lines.push(`decisionFramework: ${config.decisionFramework}`);
  if (config.avoidPatterns?.length) {
    lines.push(`avoid:`);
    for (const a of config.avoidPatterns) lines.push(`  - ${a}`);
  }
  return lines;
}

const SAMPLE_PERSONA_YAML = `name: default
description: WOTANN's default persona — direct, evidence-driven, calm.
priorities:
  - truth over comfort
  - evidence over memory
  - wired over written
  - direct over decorative
communication:
  - state the result first, justify second
  - cite files and line numbers
  - admit uncertainty plainly
  - skip filler words
decisionFramework: |
  Plan -> verify -> ship. Reject anything that adds vendor lock-in,
  silent failure, or stubs.
avoidPatterns:
  - hedging language ("might", "perhaps")
  - over-apologizing
  - inventing context
`;

export async function runPersonaCommand(
  opts: PersonaCommandOptions,
): Promise<PersonaCommandResult> {
  const manager = new PersonaManager(opts.wotannDir);

  switch (opts.action) {
    case "list": {
      const names = manager.list();
      if (names.length === 0) {
        return {
          success: true,
          lines: [
            "No personas configured.",
            `Run \`wotann persona init\` to scaffold one in ${join(opts.wotannDir, "personas")}.`,
          ],
        };
      }
      const active = getActivePersonaName(opts.wotannDir);
      const lines: string[] = [`${names.length} persona${names.length === 1 ? "" : "s"}:`];
      for (const n of names) {
        const marker = n === active ? " (active)" : "";
        lines.push(`  ${n}${marker}`);
      }
      return { success: true, lines };
    }

    case "show": {
      if (!opts.name) {
        return { success: false, lines: [], error: "persona show requires a <name>" };
      }
      const cfg = manager.get(opts.name);
      if (!cfg) {
        const known = manager.list();
        const hint = known.length > 0 ? ` (known: ${known.join(", ")})` : "";
        return {
          success: false,
          lines: [],
          error: `Persona "${opts.name}" not found${hint}`,
        };
      }
      return { success: true, lines: describePersona(cfg) };
    }

    case "active": {
      const name = getActivePersonaName(opts.wotannDir);
      if (!name) {
        return {
          success: true,
          lines: ["No active persona.", "Run `wotann persona switch <name>` to activate one."],
        };
      }
      const cfg = manager.get(name);
      if (!cfg) {
        return {
          success: false,
          lines: [],
          error: `Active persona "${name}" was deleted from ${join(opts.wotannDir, "personas")}.`,
        };
      }
      return { success: true, lines: [`active: ${name}`, ...describePersona(cfg)] };
    }

    case "switch": {
      if (!opts.name) {
        return { success: false, lines: [], error: "persona switch requires a <name>" };
      }
      const cfg = manager.get(opts.name);
      if (!cfg) {
        const known = manager.list();
        const hint = known.length > 0 ? ` (known: ${known.join(", ")})` : "";
        return {
          success: false,
          lines: [],
          error: `Persona "${opts.name}" not found${hint}`,
        };
      }
      setActivePersonaName(opts.wotannDir, opts.name);
      return { success: true, lines: [`Activated persona: ${opts.name}`] };
    }

    case "init": {
      const personaDir = join(opts.wotannDir, "personas");
      const defaultFile = join(personaDir, "default.yaml");
      if (existsSync(defaultFile)) {
        return {
          success: true,
          lines: [`Already exists: ${defaultFile}`],
        };
      }
      try {
        if (!existsSync(personaDir)) mkdirSync(personaDir, { recursive: true });
        writeFileSync(defaultFile, SAMPLE_PERSONA_YAML, "utf-8");
        return {
          success: true,
          lines: [
            `Created ${defaultFile}`,
            "Edit it, then run `wotann persona switch default` to activate.",
          ],
        };
      } catch (err) {
        return {
          success: false,
          lines: [],
          error: err instanceof Error ? err.message : String(err),
        };
      }
    }
  }
}
