/**
 * OverlayManager — mutually-exclusive overlay state machine for the v3 TUI.
 *
 * The v3 design's overlay-precedence rule (`docs/audit-2026-05-15/
 * tui-revamp-design.md`) requires that ONLY ONE overlay is mounted at
 * any time. Stacking overlays creates input-routing ambiguity (which
 * overlay owns Esc? which receives the next keystroke?) and visual
 * confusion (which border am I looking through?). The v2 shell mostly
 * sidestepped this by having only one overlay surface (the command
 * palette); v3 expands the overlay surface area, so a single source of
 * truth becomes load-bearing.
 *
 * For the v3 minimal start we support exactly three states:
 *
 *   - `none`     — no overlay mounted (the steady state).
 *   - `help`     — keybinding reference overlay.
 *   - `palette`  — command palette (slash commands + actions).
 *
 * Extension points (documented inline so the promotion phase doesn't
 * have to spelunk):
 *
 *   - `OverlayKind` is a string-literal union. Adding `"diff" |
 *     "history"` is a one-line change.
 *   - `OverlayManagerHandle.open(kind)` is the SINGLE entry point —
 *     callers never set state directly. This keeps the precedence
 *     rule centralised: if multiple call sites race to open different
 *     overlays simultaneously, the manager wins.
 *   - Esc is wired through the manager (`useInput` here) so leaf
 *     overlays never need to manage their own dismissal. The leaf
 *     just reads `state.kind` from context and renders accordingly.
 *
 * The manager intentionally does NOT render the overlays itself — it
 * exposes the state via context and lets the parent shell decide how
 * to mount them. This keeps the manager testable in isolation and
 * lets the shell paint a backdrop, dim the transcript, etc. around
 * the overlay without the manager knowing.
 */

import React, { createContext, useCallback, useContext, useMemo, useState } from "react";
import { useInput } from "ink";
import { CommandPaletteV3 } from "./CommandPaletteV3.js";
import type { SlashCommand } from "../../slash-commands/index.js";

/**
 * Overlay kinds supported by the v3 minimal start. Extension is a
 * one-line addition here plus matching mount logic in the parent shell.
 * Listed in DESCENDING precedence: when two overlays race to open at
 * the same moment, the first listed kind wins.
 */
export type OverlayKind = "none" | "help" | "palette";

/** Public state shape — what consumers read from context. */
export interface OverlayState {
  readonly kind: OverlayKind;
}

/** Imperative handle — what consumers call to drive transitions. */
export interface OverlayManagerHandle {
  readonly state: OverlayState;
  readonly open: (kind: Exclude<OverlayKind, "none">) => void;
  readonly close: () => void;
  readonly toggle: (kind: Exclude<OverlayKind, "none">) => void;
}

const DEFAULT_STATE: OverlayState = Object.freeze({ kind: "none" });

const OverlayContext = createContext<OverlayManagerHandle>({
  state: DEFAULT_STATE,
  open: () => {
    /* no-op when context isn't provided — leaves the consumer harmless */
  },
  close: () => {
    /* no-op */
  },
  toggle: () => {
    /* no-op */
  },
});

export interface OverlayManagerProps {
  readonly children: React.ReactNode;
  /**
   * Optional initial overlay — primarily used by tests to seed a
   * particular open state without driving keystrokes through the
   * stdin path.
   */
  readonly initialOverlay?: OverlayKind;
  /**
   * When `true`, Esc closes any open overlay. Defaults to `true` so
   * the standard Esc-dismiss behaviour comes for free. Pass `false`
   * when the parent shell owns its own Esc semantics (e.g. v3's
   * two-step Esc-then-cancel).
   */
  readonly closeOnEscape?: boolean;
}

/**
 * Provider — owns the overlay state machine. Mount once near the top
 * of the v3 tree; leaf components read state via `useOverlayManager()`.
 */
export function OverlayManager({
  children,
  initialOverlay = "none",
  closeOnEscape = true,
}: OverlayManagerProps): React.ReactElement {
  const [kind, setKind] = useState<OverlayKind>(initialOverlay);

  const open = useCallback((next: Exclude<OverlayKind, "none">): void => {
    // Precedence rule: opening a NEW overlay replaces whatever is
    // currently mounted. This is intentional — if a user invokes the
    // command palette while help is open, we want the palette to
    // appear without first requiring a manual Esc to dismiss help.
    setKind(next);
  }, []);

  const close = useCallback((): void => {
    setKind("none");
  }, []);

  const toggle = useCallback((target: Exclude<OverlayKind, "none">): void => {
    setKind((prev) => (prev === target ? "none" : target));
  }, []);

  // Esc dismiss — guarded by closeOnEscape so the parent shell can
  // opt out and own the keystroke itself (v3's footer uses two-step
  // Esc for a different semantic and needs to see the keystroke).
  useInput(
    (_input, key) => {
      if (!closeOnEscape) return;
      if (kind === "none") return;
      if (key.escape) {
        setKind("none");
      }
    },
    { isActive: closeOnEscape },
  );

  const handle = useMemo<OverlayManagerHandle>(
    () => ({
      state: { kind },
      open,
      close,
      toggle,
    }),
    [kind, open, close, toggle],
  );

  return <OverlayContext.Provider value={handle}>{children}</OverlayContext.Provider>;
}

/**
 * Read the live overlay state + imperative handle from any v3 leaf.
 * Returns a no-op handle if the provider isn't mounted, so leaf
 * components never need a "provider missing?" branch — they just
 * render their default behaviour.
 */
export function useOverlayManager(): OverlayManagerHandle {
  return useContext(OverlayContext);
}

// ── Palette mount helper ────────────────────────────────────────────
//
// The manager intentionally does NOT render the overlays itself — it
// owns state, not paint. But the v3 OverlayKind ladder declared
// `"palette"` before any component existed to render it, leaving the
// kind as a zombie footer hint. This helper closes that gap WITHOUT
// breaking the "manager owns state, not paint" contract: callers opt
// in by mounting `<OverlayPaletteMount commands={...} />` next to
// their other overlay slots. The helper reads the overlay state from
// context, renders nothing when the kind is not `"palette"`, and
// dispatches `onSelect` to the caller-supplied callback.
//
// Why a thin component instead of inlining the conditional in every
// shell: AppV3 today only paints a footer hint. v3-promoted shells,
// the iOS embedder, the desktop bridge, and the Tauri shell all want
// the SAME palette mount pattern. Pinning it to one component keeps
// the wire consistent — change the palette mount once here and every
// surface picks it up.

export interface OverlayPaletteMountProps {
  /**
   * Slash-router commands to surface in the palette. Typically the
   * output of `slashRouter.list()` from the shell's mount point.
   */
  readonly commands: readonly SlashCommand[];
  /**
   * Called when the user picks a command via Enter. The shell is
   * responsible for executing the handler with a proper SlashContext
   * — the mount helper deliberately does not own that wiring.
   */
  readonly onSelect: (command: SlashCommand) => void;
  /**
   * Optional max-visible override forwarded to the palette.
   */
  readonly maxVisible?: number;
}

/**
 * Render the v3 CommandPalette overlay when the active overlay kind
 * is `"palette"`. Returns `null` otherwise so the parent layout
 * doesn't reserve a row for the missing overlay.
 *
 * Dismissal is wired through the overlay handle's `close()` — the
 * palette's Esc keystroke routes back to the manager, which clears
 * the overlay state, which unmounts the palette on the next render.
 */
export function OverlayPaletteMount({
  commands,
  onSelect,
  maxVisible,
}: OverlayPaletteMountProps): React.ReactElement | null {
  const overlay = useOverlayManager();
  if (overlay.state.kind !== "palette") return null;
  return (
    <CommandPaletteV3
      commands={commands}
      onSelect={onSelect}
      onClose={overlay.close}
      maxVisible={maxVisible}
    />
  );
}
