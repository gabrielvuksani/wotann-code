/**
 * v3 TUI slash handler — `/side <prompt>` opens the ephemeral fork pane.
 *
 * Codex's ephemeral side pane (right-pane fork) is one of the four
 * TUI gaps Agent D's competitor synthesis identified. This module
 * ships the SLASH-COMMAND HALF of the wire: typing `/side check
 * what changed in main` toggles `SidePane.tsx` open with the prompt
 * pre-populated as the first user turn inside the fork.
 *
 * Pattern parity:
 *   - Mirrors `v3-intrinsics.ts`'s build/register split. The
 *     accessor surface stays minimal so the bones shell can render
 *     an honest "not wired" message via QB#6.
 *   - The handler emits NO Ink state directly — it calls back into
 *     the accessor's `toggleSidePane` / `seedSidePane` slots so the
 *     React tree owns the visibility lifecycle.
 *
 * Quality bars:
 *   QB#6 honest fallback — when no accessor is wired (bones shell),
 *        return `ok: false, reason` explaining the gap. Never silently
 *        succeed.
 *   QB#7 per-call state — closure over the accessor captured at
 *        registration time. No module-level mutation.
 *   QB#19 zombie-free — tests in `tests/ui/components/v3/SidePane.test.tsx`
 *        plus the slash-handler tests cover every code path.
 */

import type { SlashCommand, SlashContext, SlashHandler, SlashRouter } from "../index.js";

/**
 * Accessor for the side-pane lifecycle. Threaded in at registration
 * time so the handler stays pure.
 */
export interface SidePaneAccessor {
  /** Toggle the side pane visibility. */
  readonly toggleSidePane: () => void;
  /**
   * Seed the side pane's local transcript with an initial prompt
   * (typed via `/side <prompt>`). Returns true on success, false
   * when the pane isn't ready to accept the seed.
   */
  readonly seedSidePane: (prompt: string) => boolean;
  /** Whether the pane is currently visible. */
  readonly isSidePaneVisible: () => boolean;
}

function buildSideHandler(accessor: SidePaneAccessor): SlashHandler {
  return (_ctx: SlashContext, arg: string): ReturnType<SlashHandler> => {
    const prompt = arg.trim();
    const visibleBefore = accessor.isSidePaneVisible();
    accessor.toggleSidePane();
    const visibleAfter = !visibleBefore;
    if (prompt.length > 0 && visibleAfter) {
      const seeded = accessor.seedSidePane(prompt);
      if (!seeded) {
        return {
          ok: false,
          reason:
            "Side pane toggled but failed to seed the prompt. (Bones shell — the seed channel lands when AppV3 threads its in-pane composer.)",
        };
      }
      return { ok: true, message: `Side pane opened with prompt: "${prompt}"` };
    }
    return {
      ok: true,
      message: visibleAfter
        ? "Side pane opened. Type to add fork-only turns; /pin to promote, /unfork to discard."
        : "Side pane closed.",
    };
  };
}

export function buildV3SidePaneCommands(accessor: SidePaneAccessor): readonly SlashCommand[] {
  return [
    {
      id: "/side",
      description: "Toggle the ephemeral side fork pane (Cmd+Shift+S)",
      category: "Session",
      handler: buildSideHandler(accessor),
    },
  ];
}

export function registerV3SidePaneCommands(router: SlashRouter, accessor: SidePaneAccessor): void {
  for (const cmd of buildV3SidePaneCommands(accessor)) {
    router.register(cmd);
  }
}
