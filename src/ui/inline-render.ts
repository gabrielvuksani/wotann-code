/**
 * Inline-render mode gate (AppV4 flicker fix, phased rollout).
 *
 * The complete streaming-flicker fix renders the chat surface INLINE in
 * the terminal's MAIN buffer (committed history written once into native
 * scrollback via Ink `<Static>`) instead of the alternate screen buffer.
 * The alt buffer has no scrollback, so `<Static>` is incompatible with it
 * (committed rows would scroll off irrecoverably) — see
 * docs/phase-0-redesign/phase-1-inline-architecture.md §0.
 *
 * Why a flag (not default-on yet): the mount-path change can only be
 * validated for "feel" + cross-terminal correctness (iTerm2 / Terminal.app
 * / tmux) on a PHYSICAL terminal, which CI/headless harnesses cannot
 * reproduce (this is the same fragility that drove the PR #35-#38
 * raw-mode/mount hardening). So inline mode ships behind
 * `WOTANN_TUI_INLINE=1` for opt-in verification; once confirmed on a real
 * terminal it becomes the default for the chat surface.
 *
 * The objective gate (eraseLines-sequence drop ≥90% vs the alt-buffer
 * baseline) is exercised by the PTY byte-trace test, which DOES run here.
 */

/** Truthy values that opt a session into inline main-buffer rendering. */
const TRUTHY = new Set(["1", "true", "yes", "on"]);

/**
 * Whether this session should render the chat surface inline in the main
 * buffer (Ink `<Static>` committed history) rather than in the alt-screen
 * buffer. Reads `WOTANN_TUI_INLINE`; defaults OFF during the phased
 * rollout. Pass an explicit env for tests.
 */
export function isInlineRenderRequested(env: NodeJS.ProcessEnv = process.env): boolean {
  const value = env["WOTANN_TUI_INLINE"];
  if (value === undefined) return false;
  return TRUTHY.has(value.trim().toLowerCase());
}
