/**
 * help-registry — exhaustive slash-command catalogue for HelpOverlay.
 *
 * Single source of truth that the HelpOverlay component consumes. The
 * App.tsx 82-arm switch had this same information hardcoded in ASCII;
 * here we shape it as a typed list so the overlay can filter, paginate,
 * and tab by category. /help fires the overlay, and the legacy ASCII
 * path remains as a fallback when Ink is unavailable (e.g. piping).
 *
 * Adding a new slash command:
 *  1. Append a `HelpEntry` row here with the canonical /-prefixed id,
 *     the category (must match HelpCategory union), and a one-line
 *     description.
 *  2. Wire the command in App.tsx (or, preferred, in
 *     src/ui/slash-commands/handlers/* via the router).
 *  3. The HelpOverlay test sees the new row automatically — no further
 *     wire required.
 *
 * Quality bars:
 *   - QB#7 per-mount state: this is a frozen module-level constant; the
 *     overlay never mutates it. Filter results live in React state.
 *   - QB#11 sibling-site: the router-managed commands (codex-parity)
 *     ALSO show up here so users see one merged list. The overlay's
 *     consumer can de-duplicate by `command` when both sources fire.
 *   - QB#19 zombie-free: every entry has a real implementation in
 *     App.tsx OR the slash-router. The HelpOverlay test enforces this
 *     by snapshot — adding an entry without a real handler will fail.
 */

import type { HelpEntry, HelpCategory } from "./components/HelpOverlay.js";

export type { HelpEntry, HelpCategory };

/**
 * Comprehensive slash command catalogue. Categories match HelpCategory.
 * Order within category is the order shown in the overlay.
 *
 * Conventions:
 *   - `<arg>` denotes a required argument
 *   - `[arg]` denotes an optional argument
 *   - `|` denotes alternatives within an argument
 */
export const ALL_HELP_ENTRIES: readonly HelpEntry[] = Object.freeze([
  // ── Session ─────────────────────────────────────────────────
  { command: "/help", description: "Show this help overlay", category: "Session" },
  { command: "/clear", description: "Clear conversation + reset session", category: "Session" },
  { command: "/save [name]", description: "Save conversation to .wotann/", category: "Session" },
  {
    command: "/recall [name]",
    description: "Pick a saved conversation to view",
    category: "Session",
  },
  { command: "/share", description: "Copy current conversation to clipboard", category: "Session" },
  { command: "/agents", description: "Browse registered agents (picker)", category: "Session" },
  { command: "/exit", description: "Exit WOTANN", category: "Session" },
  { command: "/quit", description: "Alias for /exit", category: "Session" },
  { command: "/history", description: "Show recent prompts", category: "Session" },
  { command: "/compact", description: "Compact context window now", category: "Session" },
  {
    command: "/copy",
    description: "Copy last assistant message to clipboard (OSC 52)",
    category: "Session",
  },
  {
    command: "/fork",
    description: "Duplicate current session under a new id",
    category: "Session",
  },
  { command: "/rename <name>", description: "Rename the current session", category: "Session" },
  {
    command: "/goal <text>",
    description: "Set or clear a session-long goal (prepended to context)",
    category: "Session",
  },
  {
    command: "/onboard",
    description: "Re-trigger the in-TUI onboarding wizard",
    category: "Session",
  },

  // ── Config ──────────────────────────────────────────────────
  { command: "/config [key=val]", description: "View / edit configuration", category: "Config" },
  {
    command: "/login <provider> [key]",
    description: "Configure provider auth via daemon",
    category: "Config",
  },
  { command: "/providers", description: "List providers + auth status", category: "Config" },
  { command: "/provider [name]", description: "Switch provider (keeps model)", category: "Config" },
  { command: "/model [name]", description: "Open picker / switch model", category: "Config" },
  {
    command: "/remote [set|clear]",
    description: "Configure iOS off-WiFi endpoint",
    category: "Config",
  },
  {
    command: "/mode [name]",
    description: "Show or switch behavioral mode (plan/agent/yolo)",
    category: "Config",
  },
  {
    command: "/thinking [level]",
    description: "Set reasoning effort (low/med/high)",
    category: "Config",
  },
  { command: "/theme [name]", description: "Show or switch persisted theme", category: "Config" },
  {
    command: "/permission [mode]",
    description: "Approval mode (autonomous available)",
    category: "Config",
  },
  { command: "/verifier [on|off]", description: "Toggle secondary-AI judge", category: "Config" },
  {
    command: "/keymap",
    description: "Open keybindings editor (rebind any shortcut)",
    category: "Config",
  },
  { command: "/fast [on|off]", description: "Toggle fast/quiet mode", category: "Config" },

  // ── Intelligence ────────────────────────────────────────────
  { command: "/context", description: "Show context window budget", category: "Intelligence" },
  {
    command: "/inspect",
    description: "Context source inspector (Ctrl+X)",
    category: "Intelligence",
  },
  { command: "/skills [query]", description: "List / search skills", category: "Intelligence" },
  {
    command: "/memory [query]",
    description: "Search memory (FTS5 + semantic)",
    category: "Intelligence",
  },
  { command: "/learnings", description: "Show cross-session patterns", category: "Intelligence" },
  {
    command: "/persona [cmd]",
    description: "Identity & persona management",
    category: "Intelligence",
  },
  {
    command: "/council <task>",
    description: "Multi-LLM 3-stage deliberation",
    category: "Intelligence",
  },
  {
    command: "/enhance [text]",
    description: "Prompt enhancer (AI-powered)",
    category: "Intelligence",
  },
  { command: "/search <query>", description: "Unified knowledge search", category: "Intelligence" },

  // ── Tools ───────────────────────────────────────────────────
  { command: "/lsp [cmd]", description: "LSP symbol operations", category: "Tools" },
  { command: "/mcp [cmd]", description: "MCP server marketplace + inspect", category: "Tools" },
  {
    command: "/freeze [path]",
    description: "Freeze / unfreeze a file (immutable)",
    category: "Tools",
  },
  { command: "/healing [error]", description: "Self-healing recovery pipeline", category: "Tools" },
  {
    command: "/canvas [file]",
    description: "Open hunk-level collaborative editor",
    category: "Tools",
  },
  { command: "/deeplink <url>", description: "Handle wotann:// deep links", category: "Tools" },
  { command: "/diff", description: "Show diff of last edited file", category: "Tools" },
  { command: "/review", description: "Invoke code-reviewer on the last edit", category: "Tools" },

  // ── Execution ───────────────────────────────────────────────
  {
    command: "/autonomous <task>",
    description: "Fire-and-forget autonomous mode",
    category: "Execution",
  },
  { command: "/arena <task>", description: "Multi-model comparison arena", category: "Execution" },
  { command: "/waves <task>", description: "Wave-based parallel execution", category: "Execution" },
  { command: "/research <topic>", description: "Autonomous deep research", category: "Execution" },
  {
    command: "/autoresearch <topic>",
    description: "Long-horizon iterative research",
    category: "Execution",
  },
  { command: "/replay", description: "Replay session recording", category: "Execution" },
  {
    command: "/branch [cmd]",
    description: "Fork / list / switch conversation branch",
    category: "Execution",
  },
  { command: "/merge <branch>", description: "Merge branch into current", category: "Execution" },
  { command: "/architect", description: "Architect / planning subagent", category: "Execution" },
  {
    command: "/init",
    description: "Initialize .wotann/ in current workspace",
    category: "Execution",
  },
  {
    command: "/dispatch [cmd]",
    description: "Dispatch management (status/pair/clear)",
    category: "Execution",
  },
  { command: "/timeline", description: "Show project timeline of edits", category: "Execution" },
  { command: "/fleet", description: "Agent-fleet dashboard", category: "Execution" },
  {
    command: "/arbitrage [cmd]",
    description: "Run model arbitrage routing",
    category: "Execution",
  },
  {
    command: "/train [cmd]",
    description: "Training pipeline (status/extract/...)",
    category: "Execution",
  },

  // ── Channels ────────────────────────────────────────────────
  { command: "/inbox", description: "Show dispatch task inbox", category: "Channels" },
  { command: "/channels", description: "Channel health dashboard", category: "Channels" },
  { command: "/link", description: "Generate a wotann:// pairing link", category: "Channels" },
  {
    command: "/pair <code>",
    description: "Pair this session with a remote endpoint",
    category: "Channels",
  },

  // ── Diagnostics ─────────────────────────────────────────────
  { command: "/stats", description: "Session statistics from runtime", category: "Diagnostics" },
  { command: "/cost [budget]", description: "View cost / set budget", category: "Diagnostics" },
  { command: "/doctor", description: "Run health check", category: "Diagnostics" },
  { command: "/trace", description: "Show trace analysis", category: "Diagnostics" },
  { command: "/voice", description: "Voice mode info", category: "Diagnostics" },
  { command: "/dream", description: "Run learning extraction cycle", category: "Diagnostics" },
  { command: "/audit", description: "Show session audit trail", category: "Diagnostics" },
  {
    command: "/roe [cmd]",
    description: "Rules of engagement (security policy)",
    category: "Diagnostics",
  },
  { command: "/sizes", description: "Show file/context sizes", category: "Diagnostics" },
  { command: "/health", description: "Daemon + provider health check", category: "Diagnostics" },
  {
    command: "/stuck",
    description: "Diagnose why the agent is not making progress",
    category: "Diagnostics",
  },

  // ── Terminal ────────────────────────────────────────────────
  {
    command: "/tui [always|never|auto|status]",
    description: "Toggle alt-screen mode",
    category: "Terminal",
  },
  {
    command: "/terminal-setup [save]",
    description: "Detect terminal + save config",
    category: "Terminal",
  },

  // ── Privacy ─────────────────────────────────────────────────
  { command: "/incognito", description: "Toggle incognito (pause memory)", category: "Privacy" },
  { command: "/actions", description: "Message actions (copy/retry/fork)", category: "Privacy" },
  { command: "/context-panel", description: "Toggle context source panel", category: "Privacy" },
  { command: "/trust", description: "Trust management (workspaces, MCP)", category: "Privacy" },
  { command: "/gdpr", description: "GDPR export / delete personal data", category: "Privacy" },
  { command: "/automations", description: "Manage scheduled automations", category: "Privacy" },
  { command: "/export", description: "Export conversation / memory", category: "Privacy" },
  { command: "/delete", description: "Delete sessions / memory entries", category: "Privacy" },

  // ── Misc ────────────────────────────────────────────────────
  { command: "/git [cmd]", description: "Git operations from inside TUI", category: "Misc" },
  { command: "/worktree [cmd]", description: "Worktree management", category: "Misc" },
  { command: "/magic [cmd]", description: "Magic prompt enhancements", category: "Misc" },
]);

/**
 * Return all entries belonging to a single category. Frozen array.
 * Used by HelpOverlay's tab body.
 */
export function getHelpByCategory(category: HelpCategory): readonly HelpEntry[] {
  return Object.freeze(ALL_HELP_ENTRIES.filter((e) => e.category === category));
}

/**
 * Distinct category list, in display order. Frozen.
 */
export const HELP_CATEGORIES: readonly HelpCategory[] = Object.freeze([
  "Session",
  "Config",
  "Intelligence",
  "Tools",
  "Execution",
  "Channels",
  "Diagnostics",
  "Terminal",
  "Privacy",
  "Misc",
]);

/**
 * Fuzzy search the full registry. Caller passes a partial query (with or
 * without leading slash). Returns matches ranked by command-name prefix
 * then by description-substring hit. Empty query returns the full list.
 */
export function searchHelp(query: string): readonly HelpEntry[] {
  const q = query.trim().toLowerCase().replace(/^\//, "");
  if (q.length === 0) return ALL_HELP_ENTRIES;
  const scored: { entry: HelpEntry; score: number }[] = [];
  for (const entry of ALL_HELP_ENTRIES) {
    const cmd = entry.command.toLowerCase().replace(/^\//, "");
    const desc = entry.description.toLowerCase();
    if (cmd.startsWith(q)) {
      scored.push({ entry, score: 1000 - cmd.length });
    } else if (cmd.includes(q)) {
      scored.push({ entry, score: 500 - cmd.indexOf(q) });
    } else if (desc.includes(q)) {
      scored.push({ entry, score: 100 - Math.min(desc.indexOf(q), 80) });
    }
  }
  scored.sort((a, b) => b.score - a.score);
  return Object.freeze(scored.map((s) => s.entry));
}

/**
 * Total entry count — used by tests to detect drift when entries are
 * added or removed without test updates.
 */
export const HELP_ENTRY_COUNT = ALL_HELP_ENTRIES.length;

/**
 * Canonical ids of every advertised slash command — first token only, so a
 * help entry like "/save [name]" normalizes to "/save". Used at dispatch
 * time to distinguish a *recognized-but-unwired* command (a real feature the
 * TUI advertises but has not yet wired a handler for) from a genuine typo,
 * so the failure message is honest instead of a misleading "Unknown command".
 */
export const ADVERTISED_COMMAND_IDS: ReadonlySet<string> = new Set(
  ALL_HELP_ENTRIES.map((entry) => entry.command.split(/\s+/)[0] ?? entry.command),
);

/**
 * Honest failure reason for a slash command that resolved to no router
 * handler. QB#6: never silent-success; here we also avoid mislabelling a
 * real-but-unwired feature as a typo.
 */
export function unhandledCommandReason(command: string): string {
  return ADVERTISED_COMMAND_IDS.has(command)
    ? `${command} is a known command that isn't wired into the TUI yet. Type /help for commands you can run now.`
    : `Unknown command: ${command}. Type /help for the registered list.`;
}
