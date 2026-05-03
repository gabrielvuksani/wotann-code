/**
 * Keybinding system: configurable shortcuts for TUI navigation.
 *
 * Terminal-control conflicts to avoid: Ctrl+M (= 0x0D = Carriage Return,
 * indistinguishable from Enter), Ctrl+I (= 0x09 = Tab), Ctrl+H (= 0x08
 * = Backspace), Ctrl+J (= 0x0A = Line Feed). Standard terminals send
 * the same byte for both the chord and the special key, so any binding
 * on these chords gets swallowed by Ink's `key.return` / `key.tab` /
 * `key.backspace` handler. Modern fix: kitty/CSI-u keyboard protocol —
 * but not portable across all terminals. Until we ship that opt-in,
 * we use non-conflicting alternates: Ctrl+O for model picker, Ctrl+X
 * for context inspector.
 */

import type { KeyboardProtocolMode } from "./terminal-keyboard-protocol.js";

export interface Keybinding {
  readonly key: string;
  readonly ctrl?: boolean;
  readonly meta?: boolean;
  readonly shift?: boolean;
  readonly action: string;
  readonly description: string;
}

const DEFAULT_KEYBINDINGS: readonly Keybinding[] = [
  { key: "return", action: "send", description: "Send prompt" },
  { key: "r", ctrl: true, action: "history-search", description: "Search prompt history" },
  // Ctrl+O ("Open picker") replaces the old Ctrl+M binding — terminals
  // can't distinguish Ctrl+M from Enter, so it never fired.
  { key: "o", ctrl: true, action: "model-switch", description: "Switch model/provider" },
  { key: "t", ctrl: true, action: "thinking-depth", description: "Cycle thinking depth" },
  { key: "v", ctrl: true, action: "voice-capture", description: "Capture voice prompt" },
  { key: "/", ctrl: true, action: "global-search", description: "Global search" },
  // Codex CLI pattern: Ctrl+G launches `$VISUAL` (or `$EDITOR`)
  // pre-populated with the current input. Lets users compose long
  // prompts in their real editor (vim/neovim/vscode/etc.) instead
  // of fighting Ink's single-line input cell.
  { key: "g", ctrl: true, action: "external-editor", description: "Edit prompt in $VISUAL" },
  // Ctrl+X ("eXamine") replaces the old Ctrl+I binding — terminals
  // can't distinguish Ctrl+I from Tab, so it never fired.
  { key: "x", ctrl: true, action: "context-inspect", description: "Context source inspector" },
  { key: "b", ctrl: true, action: "terminal-blocks", description: "Toggle terminal blocks view" },
  // Wave 3G additions — command palette, clear convo, last response.
  { key: "p", ctrl: true, action: "command-palette", description: "Open command palette" },
  { key: "k", ctrl: true, action: "clear-conversation", description: "Clear conversation" },
  { key: "l", ctrl: true, action: "last-response", description: "Copy last assistant response" },
  { key: "y", ctrl: true, action: "theme-cycle", description: "Cycle Norse themes" },
  { key: "c", ctrl: true, action: "cancel", description: "Cancel / Exit" },
  { key: "d", ctrl: true, action: "exit", description: "Exit" },
  { key: "tab", action: "cycle-panel", description: "Cycle panel focus" },
  { key: "escape", action: "close-overlay", description: "Close overlay" },
  { key: "up", action: "history-prev", description: "Previous history" },
  { key: "down", action: "history-next", description: "Next history" },
];

export class KeybindingManager {
  private readonly bindings: Map<string, Keybinding> = new Map();

  constructor(
    customBindings?: readonly Keybinding[],
    protocolMode: KeyboardProtocolMode = "default",
  ) {
    const bindings = customBindings ?? DEFAULT_KEYBINDINGS;
    for (const b of bindings) {
      this.bindings.set(this.keySignature(b), b);
    }
    // When the kitty keyboard protocol is active, terminals emit
    // distinguishable sequences for Ctrl+M and Ctrl+I, so we can
    // safely add them as aliases for muscle-memory continuity. On
    // default terminals these chords still fire as Enter/Tab and never
    // reach matchKey, so the aliases are harmless when ignored.
    if (protocolMode === "kitty") {
      this.bindings.set("ctrl+m", {
        key: "m",
        ctrl: true,
        action: "model-switch",
        description: "Switch model/provider (kitty alias)",
      });
      this.bindings.set("ctrl+i", {
        key: "i",
        ctrl: true,
        action: "context-inspect",
        description: "Context source inspector (kitty alias)",
      });
    }
  }

  private keySignature(b: Pick<Keybinding, "key" | "ctrl" | "meta" | "shift">): string {
    const parts: string[] = [];
    if (b.ctrl) parts.push("ctrl");
    if (b.meta) parts.push("meta");
    if (b.shift) parts.push("shift");
    parts.push(b.key);
    return parts.join("+");
  }

  matchKey(input: string, key: { ctrl?: boolean; meta?: boolean; shift?: boolean }): string | null {
    const sig = this.keySignature({ key: input, ...key });
    const binding = this.bindings.get(sig);
    return binding?.action ?? null;
  }

  getBindings(): readonly Keybinding[] {
    return [...this.bindings.values()];
  }

  getBindingForAction(action: string): Keybinding | undefined {
    return [...this.bindings.values()].find((b) => b.action === action);
  }

  rebind(action: string, newKey: Omit<Keybinding, "action" | "description">): boolean {
    const existing = [...this.bindings.entries()].find(([_, b]) => b.action === action);
    if (!existing) return false;

    const [oldSig, oldBinding] = existing;
    this.bindings.delete(oldSig);

    const newBinding: Keybinding = {
      ...newKey,
      action: oldBinding.action,
      description: oldBinding.description,
    };
    this.bindings.set(this.keySignature(newBinding), newBinding);
    return true;
  }
}
