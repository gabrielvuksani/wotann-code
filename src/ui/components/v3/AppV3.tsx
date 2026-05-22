/**
 * AppV3 — slim "capability-tier" TUI shell (v3 evolution of AppV2).
 *
 * See `docs/audit-2026-05-15/tui-revamp-design.md` for the full v3
 * rationale. The TL;DR:
 *
 *   - v1 (legacy `App.tsx`) — the 6 000-line orchestration shell that
 *     owns full runtime wiring, hooks, mode cycling, agent dispatch,
 *     computer-use bindings, etc. The production default.
 *   - v2 (`AppV2.tsx`) — visual redesign of the composer frame and the
 *     "one bordered surface per visible frame" rule. Opt-in.
 *   - v3 (this file) — same visual evolution PLUS terminal-capability
 *     tiering. A single `CapabilityProfile` flows down so every leaf
 *     component knows what glyphs / borders / colour fidelity the host
 *     terminal can reliably render. v3 is now the DEFAULT.
 *
 * 2026-05-16 revamp summary:
 *   - GradientBanner no longer double-renders at narrow widths
 *     (single-row spacer-based layout — see GradientBanner.tsx).
 *   - Slash commands typed in the composer are routed through the
 *     slash router instead of echoed as user messages. `/model`,
 *     `/provider`, `/help`, `/status`, `/clear`, `/quit` are wired.
 *   - Typed-slash auto-suggest panel mounts above the composer when
 *     the draft starts with `/` (TypedSlashPanel).
 *   - Slash results render as a SystemMessageCard with a distinct
 *     `⟫ system` gutter so they don't look like user prompts.
 *   - Splash variant cycle: `.` (when input is empty) rotates the
 *     gradient ramp through 3 deterministic variants.
 *
 * Scope discipline (mirrors the v2 comment): AppV3 is *slim*. It does
 * NOT re-implement the legacy orchestration surface — when v3 is
 * promoted to default, the legacy shell will be retired in a separate
 * change. This file ships the new layout proof so:
 *
 *   1. The opt-in shell renders end-to-end without touching App.tsx
 *      or AppV2.tsx.
 *   2. The component tree (GradientBanner + ModeCycle + Composer +
 *      StatusBar + TypedSlashPanel + Transcript + tier indicator) is
 *      exercised by the bootstrap path.
 *   3. Snapshot + integration tests can mount `<AppV3 />` standalone.
 *
 * The prop shape mirrors AppV2 verbatim so the bootstrap step can swap
 * between v2 and v3 without touching anything except the import.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Box, Text, useInput } from "ink";
import type { AgentMessage, ProviderName, ProviderStatus } from "../../../core/types.js";
import type { WotannRuntime } from "../../../core/runtime.js";
import { ThemeProvider, useThemeTone } from "../../theme/context.js";
import { PALETTES, ThemeManager } from "../../themes.js";
import { detectCapabilityProfile, type CapabilityProfile } from "../../capability-tier.js";
import { PromptInput } from "../PromptInput.js";
import { Composer } from "./Composer.js";
import { StatusBar } from "./StatusBar.js";
import { Transcript, type TranscriptMessageV3, type TranscriptRole } from "./Transcript.js";
import { WidthAwareLayout, useTerminalWidth } from "./WidthAwareLayout.js";
import { OverlayManager, OverlayPaletteMount, useOverlayManager } from "./OverlayManager.js";
import { OnboardingTour, type OnboardingResult } from "./OnboardingTour.js";
import { shouldShowOnboardingTour } from "./onboarding-gate.js";
import { buildOnboardingAuthChoices } from "../../../providers/onboarding-auth-choices.js";
import { trustWorkspace } from "../../../utils/trusted-workspaces.js";
import {
  createSlashRouter,
  type SlashCommand,
  type SlashContext,
  type SlashRouter,
} from "../../slash-commands/index.js";
import { TERMINAL_COMMANDS } from "../../slash-commands/handlers/terminal.js";
import { CODEX_PARITY_COMMANDS } from "../../slash-commands/handlers/codex-parity.js";
import { CROSS_SURFACE_COMMANDS } from "../../slash-commands/handlers/cross-surface.js";
import {
  buildV3IntrinsicCommands,
  type ShellStateAccessor,
} from "../../slash-commands/handlers/v3-intrinsics.js";
import { GradientBanner, type BannerState } from "./GradientBanner.js";
import { ModeCycle, type AgentMode } from "./ModeCycle.js";
import { ProviderStrip } from "./ProviderStrip.js";
import { TypedSlashPanel, draftIsExactSlashMatch } from "./TypedSlashPanel.js";
import { formatSlashResultMessage } from "./SystemMessageCard.js";

export interface AppV3Props {
  readonly version: string;
  readonly providers: readonly ProviderStatus[];
  readonly initialModel?: string;
  readonly initialProvider?: ProviderName;
  readonly initialMessages?: readonly AgentMessage[];
  readonly runtime?: WotannRuntime;
  /**
   * Optional capability-profile override — primarily for tests so the
   * tier is deterministic without manipulating `process.env`. When
   * absent, the profile is detected from the live environment.
   */
  readonly profileOverride?: CapabilityProfile;
  /**
   * Optional width override forwarded to the inner `WidthAwareLayout`.
   * Lets tests pin a deterministic breakpoint without monkey-patching
   * `process.stdout.columns`.
   */
  readonly columnsOverride?: number;
}

/**
 * Map an AgentMessage onto a v3 TranscriptMessage. The role taxonomy
 * matches one-to-one across v1/v2/v3; we just wrap each message with
 * a stable id (using the index since AgentMessage doesn't carry one).
 *
 * Role coercion: AgentMessage's role is a wider union than v3's
 * TranscriptRole. The runtime mostly emits `user`/`assistant`; anything
 * else (e.g. `developer`) falls back to `system` so the row still
 * renders without a missing-style crash.
 */
function toTranscriptMessages(messages: readonly AgentMessage[]): readonly TranscriptMessageV3[] {
  return messages.map((msg, i) => ({
    id: `msg-${i}`,
    role: normaliseRole(msg.role),
    content: msg.content,
  }));
}

function normaliseRole(role: string): TranscriptRole {
  if (role === "user" || role === "assistant" || role === "system" || role === "tool") {
    return role;
  }
  return "system";
}

/**
 * Reuse the legacy ThemeManager so the same UI state file
 * (`~/.wotann/ui-state.json` per project) honours v1↔v2↔v3 transitions.
 * Hold the manager in a ref so re-renders don't clobber the persisted
 * theme choice mid-session.
 */
function useThemeManager(): ThemeManager {
  const ref = useRef<ThemeManager | null>(null);
  if (ref.current === null) {
    ref.current = new ThemeManager("dark");
  }
  return ref.current;
}

/**
 * Inner shell — composes the chrome contract (GradientBanner + ModeCycle
 * + body + Composer + StatusBar) and wires slash-command dispatch.
 *
 * Lives in its own component so the OverlayManager + Theme + Width
 * providers wrap once at the AppV3 root and the inner component is free
 * to call `useOverlayManager` + `useThemeTone`.
 */
/**
 * Welcome-screen affordance when no provider is configured and the
 * tour was skipped / already completed. Replaces the old orphaned
 * empty `providers ` label with the competitor-standard auth handoff.
 * Choices are registry-derived (the subscription/auto-detect surface
 * is structurally excluded — user directive 2026-05-18).
 */
function NoProviderHint(): React.ReactElement {
  const { tone } = useThemeTone();
  const choices = useMemo(() => buildOnboardingAuthChoices().slice(0, 4), []);
  return (
    <Box flexDirection="column">
      <Text color={tone.muted}>No provider configured — authenticate the standard way:</Text>
      {choices.map((c) => (
        <Text key={c.id} color={tone.muted}>
          {"  • "}
          {c.label}: {c.hint}
        </Text>
      ))}
    </Box>
  );
}

function AppV3Inner({
  providers,
  initialModel,
  initialProvider,
  messages,
  isStreaming,
  draftValue,
  setDraftValue,
  setMessages,
  profile,
  runtime,
  escPrimed,
  quitConfirm,
  bannerVariant,
  setBannerVariant,
  slashRouter,
  slashContext,
  themeManager,
  tourResolved,
  setTourResolved,
  persistedOnboarded,
}: {
  readonly providers: readonly ProviderStatus[];
  readonly initialModel: string;
  readonly initialProvider: ProviderName;
  readonly messages: readonly AgentMessage[];
  readonly isStreaming: boolean;
  readonly draftValue: string;
  readonly setDraftValue: (value: string) => void;
  readonly setMessages: React.Dispatch<React.SetStateAction<readonly AgentMessage[]>>;
  readonly profile: CapabilityProfile;
  readonly runtime: WotannRuntime | undefined;
  readonly escPrimed: boolean;
  readonly quitConfirm: boolean;
  readonly bannerVariant: number;
  readonly setBannerVariant: React.Dispatch<React.SetStateAction<number>>;
  readonly slashRouter: SlashRouter;
  readonly slashContext: SlashContext;
  readonly themeManager: ThemeManager;
  readonly tourResolved: boolean;
  readonly setTourResolved: React.Dispatch<React.SetStateAction<boolean>>;
  readonly persistedOnboarded: boolean;
}): React.ReactElement {
  const { tone } = useThemeTone();
  const overlay = useOverlayManager();

  // Palette commands list — re-materialised whenever the router emits a
  // new registration. The router itself is stable per mount.
  const paletteCommands: readonly SlashCommand[] = useMemo(() => slashRouter.list(), [slashRouter]);

  const transcriptMessages = useMemo(() => toTranscriptMessages(messages), [messages]);

  // ── Keyboard wiring ───────────────────────────────────────────────
  // Ctrl+K / Ctrl+P opens the modal palette (Codex / Crush / Cursor
  // muscle memory). `.` rotates the gradient variant ONLY when the
  // composer is empty so we don't intercept the dot from a typed
  // slash-command argument or filename.
  useInput((input, key) => {
    if (key.ctrl && (input === "k" || input === "p")) {
      overlay.open("palette");
      return;
    }
    if (input === "." && draftValue.length === 0 && !key.ctrl && !key.meta) {
      setBannerVariant((v) => v + 1);
    }
  });

  // Ready state (no transcript yet) — shows GradientBanner + ModeCycle +
  // ProviderStrip + ready hint. Once the user submits, the transcript
  // replaces the ready-state body.
  const showSplash = transcriptMessages.length === 0;

  // Sticky-layout terminal geometry (Phase H, 2026-05-22). `rows` makes
  // the outer Box fill the viewport so the composer pins to the bottom
  // and the transcript fills the middle. Subscribes to terminal resize
  // via WidthAwareLayout context.
  const { rows: terminalRows } = useTerminalWidth();

  // Status data — runtime when present, honest zeros otherwise. The
  // promotion phase will lift the legacy runtime wiring here.
  const usedTokens = 0;
  const maxTokens = runtime?.getMaxContextTokens?.() ?? 200_000;

  // ── Submit handler ────────────────────────────────────────────────
  // The core fix for the "/model echoes as user message" bug:
  //   1. trim the input
  //   2. if it starts with `/`, route through slashRouter.dispatch()
  //      and surface the result as a SystemMessageCard
  //   3. otherwise fall through to the existing user-message echo
  //      (promotion will replace this with runtime.query())
  const handleSubmit = useCallback(
    (value: string): void => {
      const trimmed = value.trim();
      if (trimmed.length === 0) return;
      if (trimmed.startsWith("/")) {
        // Parse `/cmd arg1 arg2 ...` — the dispatcher accepts the bare
        // command id as the routing key and the rest of the line as the
        // argument string.
        const firstSpace = trimmed.indexOf(" ");
        const cmd = firstSpace === -1 ? trimmed : trimmed.slice(0, firstSpace);
        const arg = firstSpace === -1 ? "" : trimmed.slice(firstSpace + 1);
        // Reset the composer immediately — the dispatch is async and we
        // don't want the draft to linger as if the command failed to
        // submit.
        setDraftValue("");
        // Echo the user's typed command into the transcript so the
        // turn boundary is visible — this is the same pattern claude-
        // code uses for "/" commands. We use the standard `user` role
        // so the message renders with the regular gutter.
        setMessages((prev) => [...prev, { role: "user", content: trimmed }]);
        // Fire the dispatch. The router is async-capable, so we wrap
        // in an IIFE to keep handleSubmit's signature synchronous.
        void (async () => {
          try {
            const result = await slashRouter.dispatch(cmd, arg, slashContext);
            if (result === null) {
              // No handler registered — surface an honest failure
              // rather than swallow the keypress. This is the QB#6
              // contract: never silent-success on a typed command.
              const formatted = formatSlashResultMessage({
                command: cmd,
                ok: false,
                reason: `Unknown command: ${cmd}. Type /help for the registered list.`,
              });
              setMessages((prev) => [...prev, { role: "system", content: formatted }]);
              return;
            }
            if (result.ok) {
              if (result.message !== undefined && result.message.length > 0) {
                const formatted = formatSlashResultMessage({
                  command: cmd,
                  ok: true,
                  body: result.message,
                });
                setMessages((prev) => [...prev, { role: "system", content: formatted }]);
              } else if (result.mountOverlay !== undefined) {
                // Overlay-mount results don't have a textual message;
                // surface a confirmation so the user knows the command
                // landed. The overlay itself is mounted by the App
                // (when the helper exists); the bones shell logs a
                // breadcrumb so the dispatch isn't silent.
                const formatted = formatSlashResultMessage({
                  command: cmd,
                  ok: true,
                  body: `Overlay requested: ${result.mountOverlay.kind}`,
                });
                setMessages((prev) => [...prev, { role: "system", content: formatted }]);
              }
              // If result.ok && no message && no overlay, dispatch was
              // intentionally silent (e.g. /quit). Don't add a system
              // message row.
            } else {
              const formatted = formatSlashResultMessage({
                command: cmd,
                ok: false,
                reason: result.reason,
              });
              setMessages((prev) => [...prev, { role: "system", content: formatted }]);
            }
          } catch (err) {
            // Dispatch never throws (router catches), but defence in depth.
            const reason = err instanceof Error ? err.message : String(err);
            const formatted = formatSlashResultMessage({
              command: cmd,
              ok: false,
              reason: `Dispatch threw: ${reason}`,
            });
            setMessages((prev) => [...prev, { role: "system", content: formatted }]);
          }
        })();
        return;
      }
      // Regular user message — echo to the transcript. Promotion will
      // wire this through runtime.query().
      setMessages((prev) => [...prev, { role: "user", content: trimmed }]);
      setDraftValue("");
    },
    [setMessages, setDraftValue, slashRouter, slashContext],
  );

  const handleChange = useCallback(
    (value: string): void => {
      setDraftValue(value);
    },
    [setDraftValue],
  );

  // Banner state derives from runtime + streaming + provider availability.
  // Auto-advance contract per spec; explicit user override via Shift+Tab
  // is handled by a separate keybind (followup commit), defaulting to
  // "ask" today.
  const bannerState: BannerState =
    providers.length === 0
      ? "onboarding"
      : runtime === undefined
        ? "offline"
        : isStreaming
          ? "streaming"
          : "ready";
  const currentMode: AgentMode = isStreaming ? "execute" : "ask";

  // Show the typed-slash auto-suggest above the composer whenever the
  // draft starts with `/`. The panel is purely visual — it doesn't
  // take input. The composer (PromptInput) keeps owning every keystroke.
  const showTypedSlashPanel = draftValue.startsWith("/");
  // Exact-match flag — drives a small inline hint near the composer so
  // the user sees that Enter will dispatch the typed command.
  const draftMatchesCommand = useMemo(
    () => draftIsExactSlashMatch(paletteCommands, draftValue),
    [paletteCommands, draftValue],
  );

  // ── First-run OnboardingTour wiring ───────────────────────────────
  // The 551-LOC tour was a zombie; the banner promised "first time?
  // let's get you set up / ESC skip" but nothing mounted. This makes
  // the promise real. Auth choices are provider-agnostic (registry-
  // derived, subscription/auto-detect surface structurally excluded —
  // user directive 2026-05-18). Theme list comes from the same
  // ThemeManager that persists the choice.
  const tourAuthChoices = useMemo(() => buildOnboardingAuthChoices(), []);
  const tourThemeChoices = useMemo(
    () => themeManager.getThemeNames().map((name) => ({ id: name, label: name })),
    [themeManager],
  );
  const showTour = shouldShowOnboardingTour({
    providerCount: providers.length,
    hasTranscript: transcriptMessages.length > 0,
    sessionResolved: tourResolved,
    persistedOnboarded,
  });
  const finishTour = useCallback(
    (result: OnboardingResult): void => {
      if (result.themeId) themeManager.setTheme(result.themeId);
      if (result.trustedDir) trustWorkspace(process.cwd());
      // Durably persist EVERY captured value (QB#6 — no silent drop):
      // onboarded flag (never nag again), chosen provider (drives the
      // post-tour auth hint), vim keymap preference.
      themeManager.persist({
        onboarded: true,
        onboardedProvider: result.authProviderId ?? undefined,
        vimKeymap: result.vimKeymap,
      });
      setTourResolved(true);
    },
    [themeManager, setTourResolved],
  );
  const skipTour = useCallback((): void => {
    // ESC skip is still a resolution — competitor-standard: don't
    // re-prompt every launch. Persist `onboarded` so it stays skipped.
    themeManager.persist({ onboarded: true });
    setTourResolved(true);
  }, [themeManager, setTourResolved]);

  // Sticky-layout refactor (Phase H, 2026-05-22): wrap the whole shell in
  // a full-height flex-column so the composer pins to the bottom and the
  // transcript fills the middle, matching Claude Code / Codex / OpenCode
  // chrome behavior. Header content (welcome brand or active transcript)
  // lives in the middle (flexGrow:1); composer + StatusBar stack at the
  // bottom and never scroll off. `terminalRows` comes from the resize-
  // aware WidthAwareLayout context so the layout adapts on terminal
  // resize.
  return (
    <Box flexDirection="column" height={terminalRows}>
      {/* Top region: transcript or welcome — fills remaining vertical space.
          flexGrow:1 + flexShrink:1 makes this region absorb the difference
          between total terminal rows and the composer/statusbar rows. */}
      <Box flexDirection="column" flexGrow={1} flexShrink={1} overflow="hidden">
        {showSplash ? (
          <Box flexDirection="column">
            {/* Minimal welcome chrome (2026-05-22): the gradient banner + mode-
                cycle stepper + persistent ProviderStrip are gated behind
                WOTANN_TUI_HEAVY=1. Default is Claude-Code-/Codex-/OpenCode-style
                minimal — a single brand line + one-line ready hint + composer.
                Per feedback 2026-05-17: "the UI isnt quite what I like…
                Minimal yet powerful. It's just a bit too much." */}
            {process.env["WOTANN_TUI_HEAVY"] === "1" ? (
              <>
                <GradientBanner profile={profile} state={bannerState} variant={bannerVariant} />
                <ModeCycle profile={profile} currentMode={currentMode} />
              </>
            ) : null}
            {showTour ? (
              <Box marginTop={process.env["WOTANN_TUI_HEAVY"] === "1" ? 1 : 0}>
                <OnboardingTour
                  profile={profile}
                  authChoices={tourAuthChoices}
                  themeChoices={tourThemeChoices}
                  onComplete={finishTour}
                  onDismiss={skipTour}
                />
              </Box>
            ) : (
              <Box
                flexDirection="column"
                marginTop={process.env["WOTANN_TUI_HEAVY"] === "1" ? 1 : 0}
                marginBottom={1}
                paddingLeft={2}
              >
                {process.env["WOTANN_TUI_HEAVY"] !== "1" && (
                  <Box marginBottom={1}>
                    <Text color={tone.primary} bold>
                      WOTANN
                    </Text>
                  </Box>
                )}
                <Text color={tone.muted}>
                  Ready. Type to begin, / for commands, @ to reference files.
                </Text>
                {providers.length === 0 ? (
                  <Box marginTop={1}>
                    <NoProviderHint />
                  </Box>
                ) : process.env["WOTANN_TUI_HEAVY"] === "1" ? (
                  <Box marginTop={1}>
                    <ProviderStrip providers={providers} profile={profile} />
                  </Box>
                ) : null}
              </Box>
            )}
          </Box>
        ) : (
          <Box flexDirection="column" marginTop={1} marginBottom={1}>
            <Transcript messages={transcriptMessages} profile={profile} />
          </Box>
        )}
      </Box>

      {/* Bottom region: typed-slash panel (when /-typing) + composer +
          StatusBar. Auto-flexShrink so these never get pushed off screen
          regardless of transcript length. */}
      <Box flexDirection="column" flexShrink={0}>
        {/* Typed-slash auto-suggest panel — mounts above the composer
            whenever the draft starts with `/`. Visual-only; no keyboard
            ownership. */}
        {showTypedSlashPanel && (
          <Box marginBottom={0}>
            <TypedSlashPanel draft={draftValue} commands={paletteCommands} />
          </Box>
        )}

        {/* Composer — borderless, just the input. The `> ` prefix is owned
            by PromptInput. Sticky at the bottom via the outer flex-column
            with height={terminalRows}. */}
        <Composer profile={profile}>
          <PromptInput
            onSubmit={handleSubmit}
            onChange={handleChange}
            isStreaming={isStreaming}
            value={draftValue}
          />
        </Composer>
      </Box>

      {/* CommandPalette overlay — auto-renders ONLY when overlay state is
          "palette". The OverlayPaletteMount helper handles the conditional
          mount + Esc-to-dismiss wiring via the overlay handle. Commands
          come from the inner router; selection dispatches to that router
          and closes the overlay. */}
      <OverlayPaletteMount
        commands={paletteCommands}
        onSelect={(cmd) => {
          // Dispatch through the router with the empty arg + the real
          // slash context (so /clear actually clears, etc.). Close the
          // overlay after selection so muscle memory matches Codex/Crush.
          void (async () => {
            try {
              const result = await slashRouter.dispatch(cmd.id, "", slashContext);
              if (result === null) {
                const formatted = formatSlashResultMessage({
                  command: cmd.id,
                  ok: false,
                  reason: `Unknown command: ${cmd.id}.`,
                });
                setMessages((prev) => [...prev, { role: "system", content: formatted }]);
                return;
              }
              if (result.ok && result.message !== undefined) {
                const formatted = formatSlashResultMessage({
                  command: cmd.id,
                  ok: true,
                  body: result.message,
                });
                setMessages((prev) => [...prev, { role: "system", content: formatted }]);
              } else if (!result.ok) {
                const formatted = formatSlashResultMessage({
                  command: cmd.id,
                  ok: false,
                  reason: result.reason,
                });
                setMessages((prev) => [...prev, { role: "system", content: formatted }]);
              }
            } catch {
              // Router catches handler exceptions; this branch is defence
              // in depth.
            }
          })();
          overlay.close();
        }}
      />

      {/* Footer hints — Esc-prime / Ctrl-C-quit / overlay state, all on one
          row above the bottom statusline. Empty when idle. Also surfaces a
          subtle "Enter dispatches" hint when the user has typed an exact
          slash-command match — visual confirmation that submission will
          run the command rather than echo as a user message. */}
      {(escPrimed || quitConfirm || overlay.state.kind !== "none" || draftMatchesCommand) && (
        <Box paddingX={2} marginTop={1}>
          {escPrimed && <Text color={tone.warning}>Press Esc again to cancel · </Text>}
          {quitConfirm && <Text color={tone.warning}>Press Ctrl+C again to quit · </Text>}
          {overlay.state.kind === "help" && <Text color={tone.muted}>help · Esc to close</Text>}
          {overlay.state.kind === "palette" && (
            <Text color={tone.muted}>palette · Esc to close</Text>
          )}
          {draftMatchesCommand && overlay.state.kind === "none" && (
            <Text color={tone.success}>Enter dispatches {draftValue.split(/\s+/)[0]}</Text>
          )}
        </Box>
      )}

      {/* Chrome row last — claude-hud-condensed bottom statusline. */}
      <Box marginTop={1}>
        <StatusBar
          model={initialModel}
          provider={initialProvider}
          mode={currentMode}
          usedTokens={usedTokens}
          maxTokens={maxTokens}
          costUsd={0}
          reads={0}
          edits={0}
          bashCalls={0}
          isStreaming={isStreaming}
          profile={profile}
        />
      </Box>
    </Box>
  );
}

export function AppV3({
  // `version` is accepted in the public AppV3Props for back-compat with
  // existing call-sites but is no longer rendered by the chrome contract
  // (the gradient banner replaced the version-tagged splash). Prefixed
  // with `_` so the noUnusedParameters check is satisfied while the
  // prop stays in the public interface.
  version: _version,
  providers,
  initialModel = "",
  initialProvider = "" as ProviderName,
  initialMessages = [],
  runtime,
  profileOverride,
  columnsOverride,
}: AppV3Props): React.ReactElement {
  const themeManager = useThemeManager();
  const [palette, setPalette] = useState(themeManager.getCurrent().colors);
  // Local message log — bones shell only. The promotion step wires it
  // through WotannRuntime.query() the same way the legacy App.tsx does.
  const [messages, setMessages] = useState<readonly AgentMessage[]>([...initialMessages]);
  const [isStreaming] = useState(false);
  const [draftValue, setDraftValue] = useState("");
  const [escPrimed, setEscPrimed] = useState(false);
  const [quitConfirm, setQuitConfirm] = useState(false);
  // Banner variant counter — `.` rotates through the gradient ramps.
  // Lives at the AppV3 root so the variant survives any inner state
  // changes (transcript updates, draft typing).
  const [bannerVariant, setBannerVariant] = useState(0);
  // First-run OnboardingTour session gate. `persistedOnboarded` is read
  // once (a prior session completed/skipped it → never nag again);
  // `tourResolved` collapses it the moment the user finishes/skips THIS
  // session so it doesn't flash back on the next render.
  const [tourResolved, setTourResolved] = useState(false);
  const persistedOnboarded = useMemo(
    () => themeManager.readPersistedState().onboarded === true,
    [themeManager],
  );

  // Capability profile — detect ONCE at mount. The tier is a property
  // of the host terminal, not the running session, so re-detecting
  // mid-session would only mask bugs in the env detection layer.
  // Tests pass `profileOverride` to pin a deterministic tier.
  const profile = useMemo<CapabilityProfile>(
    () => profileOverride ?? detectCapabilityProfile(),
    [profileOverride],
  );

  // ── Slash router — built once per mount with the full command bundle
  //
  // The router and the SlashContext are stable per session (QB#7). The
  // router is given the intrinsic v3 commands (model/provider/help/...)
  // plus the existing terminal/codex-parity/cross-surface bundles so
  // every command the palette lists is also dispatchable from typing.
  //
  // The context's `sysMsg` writes into the transcript via setMessages so
  // handlers that emit informational text (e.g. /tui status) surface
  // their output instead of disappearing into stderr.
  const slashContextRef = useRef<SlashContext | null>(null);
  const slashRouter = useMemo<SlashRouter>(() => {
    const router = createSlashRouter();
    const shellState: ShellStateAccessor = {
      getModel: () => initialModel,
      getProvider: () => initialProvider,
      getMode: () => (isStreaming ? "execute" : "ask"),
      listProviders: () => providers.map((p) => ({ name: p.provider, available: p.available })),
      listCommands: () => router.list().map((c) => ({ id: c.id, description: c.description })),
      clearTranscript: () => setMessages([]),
      // Quit is intentionally NOT wired in the bones shell — the user
      // expects Ctrl+C to exit, and /quit prints an informational
      // message explaining that.
    };
    for (const cmd of buildV3IntrinsicCommands(shellState)) router.register(cmd);
    for (const cmd of TERMINAL_COMMANDS) router.register(cmd);
    for (const cmd of CODEX_PARITY_COMMANDS) router.register(cmd);
    for (const cmd of CROSS_SURFACE_COMMANDS) router.register(cmd);
    return router;
    // Intentionally stable for the session lifetime — the live-state
    // accessors (getMode, listCommands) are called on every dispatch so
    // current values flow without rebuilding the router. We do NOT
    // include `initialModel`/`initialProvider` in deps because they're
    // only the seed values; updates to the live model/provider will
    // route through the promoted shell's state, not the prop. The
    // `react-hooks/exhaustive-deps` rule is not in this repo's ESLint
    // config, so an inline disable is not needed and would itself
    // fail lint with "rule not found".
  }, []);

  if (slashContextRef.current === null) {
    slashContextRef.current = {
      sysMsg: (content: string) => {
        // Surface handler-emitted text as a non-card system message so
        // it doesn't compete with the formatted slash-result cards. This
        // path is rarely hit today — most v3 handlers return a
        // `message` instead.
        setMessages((prev) => [...prev, { role: "system", content }]);
      },
      sessionId: undefined,
      getLastAssistantMessage: () => {
        for (let i = messages.length - 1; i >= 0; i--) {
          const msg = messages[i];
          if (msg !== undefined && msg.role === "assistant") return msg.content;
        }
        return undefined;
      },
      getLastEditedFile: () => undefined,
      env: process.env,
      setEnv: (key: string, value: string | undefined) => {
        if (value === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = value;
        }
      },
      setGoal: () => {
        /* runtime-bound — bones shell no-op */
      },
      getGoal: () => undefined,
      renameSession: () => false,
      forkSession: () => undefined,
      invokeReviewer: async () => {
        /* runtime-bound — bones shell no-op */
      },
    };
  }

  // Theme cycle (Ctrl+Y), Esc-prime (two-step cancel), and Ctrl+C
  // (two-step quit) all mirror AppV2 so muscle memory carries over.
  useInput((input, key) => {
    if (key.ctrl && input === "y") {
      const names = themeManager.getThemeNames();
      const currentName = themeManager.getCurrent().name;
      const i = names.indexOf(currentName);
      const next = names[(i + 1) % names.length] ?? "dark";
      themeManager.setTheme(next);
      setPalette(themeManager.getCurrent().colors);
      return;
    }
    if (key.escape) {
      setEscPrimed((prev) => !prev);
      return;
    }
    if (key.ctrl && input === "c") {
      setQuitConfirm((prev) => !prev);
      return;
    }
  });

  // Auto-clear escPrimed / quitConfirm after 2s so a single press
  // doesn't latch the warning indefinitely.
  useEffect(() => {
    if (!escPrimed && !quitConfirm) return undefined;
    const id = setTimeout(() => {
      setEscPrimed(false);
      setQuitConfirm(false);
    }, 2000);
    return () => clearTimeout(id);
  }, [escPrimed, quitConfirm]);

  return (
    <ThemeProvider palette={palette ?? PALETTES.dark}>
      <WidthAwareLayout overrideColumns={columnsOverride}>
        {/* closeOnEscape: false — the shell already owns Esc for the
            two-step prime/cancel semantic. The overlay manager would
            otherwise swallow the first Esc press and prevent the
            prime from latching. */}
        <OverlayManager closeOnEscape={false}>
          <AppV3Inner
            providers={providers}
            initialModel={initialModel}
            initialProvider={initialProvider}
            messages={messages}
            isStreaming={isStreaming}
            draftValue={draftValue}
            setDraftValue={setDraftValue}
            setMessages={setMessages}
            profile={profile}
            runtime={runtime}
            escPrimed={escPrimed}
            quitConfirm={quitConfirm}
            bannerVariant={bannerVariant}
            setBannerVariant={setBannerVariant}
            slashRouter={slashRouter}
            slashContext={slashContextRef.current}
            themeManager={themeManager}
            tourResolved={tourResolved}
            setTourResolved={setTourResolved}
            persistedOnboarded={persistedOnboarded}
          />
        </OverlayManager>
      </WidthAwareLayout>
    </ThemeProvider>
  );
}
