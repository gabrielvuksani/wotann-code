/**
 * v3 TUI shell barrel — re-exports the capability-tier redesign surfaces.
 *
 * The full design rationale lives at
 * `docs/audit-2026-05-15/tui-revamp-design.md` (Proposal C → tier-aware v3).
 *
 * Why a barrel: the v3 shell is opt-in (`WOTANN_TUI_V3=composer-frame` or
 * `--tui-v3`). Mounting `<AppV3 />` from `src/index.ts` imports here so
 * the existing `<WotannApp />` and `<AppV2 />` import graphs stay
 * unchanged when v3 is not selected.
 *
 * Nothing else in `src/ui/` may depend on this barrel today — the
 * legacy `App.tsx` and `AppV2` deliberately ignore v3. Promotion is a
 * separate step once v3 has lived alongside v1+v2 for a release cycle.
 */

export { AppV3 } from "./AppV3.js";
export type { AppV3Props } from "./AppV3.js";

export { Splash } from "./Splash.js";
export type { SplashProps } from "./Splash.js";

export { Composer } from "./Composer.js";
export type { ComposerProps } from "./Composer.js";

export { Transcript } from "./Transcript.js";
export type {
  TranscriptProps,
  TranscriptRole,
  TranscriptMessageV3,
  TranscriptAttachmentV3,
} from "./Transcript.js";

export { StatusBar } from "./StatusBar.js";
export type { StatusBarProps } from "./StatusBar.js";

export { CapabilityTierIndicator } from "./CapabilityTierIndicator.js";
export type { CapabilityTierIndicatorProps } from "./CapabilityTierIndicator.js";

export { OSKeyLabel } from "./OSKeyLabel.js";
export type { OSKeyLabelProps } from "./OSKeyLabel.js";

export { WidthAwareLayout, useTerminalWidth } from "./WidthAwareLayout.js";
export type { WidthAwareLayoutProps, TerminalWidthState } from "./WidthAwareLayout.js";

export { OverlayManager, useOverlayManager, OverlayPaletteMount } from "./OverlayManager.js";
export type {
  OverlayManagerProps,
  OverlayState,
  OverlayKind,
  OverlayManagerHandle,
  OverlayPaletteMountProps,
} from "./OverlayManager.js";

// ── v3 modal command palette (Ctrl+P / explicit-open overlay) ────────
// CommandPaletteV3 closes the zombie OverlayKind="palette" hint — the
// kind was declared by OverlayManager but no component was mounted.
// The mount helper above (`OverlayPaletteMount`) is the recommended
// integration point; the bare component is exported for tests + shells
// that want to compose their own overlay slot.
export { CommandPaletteV3 } from "./CommandPaletteV3.js";
export type { CommandPaletteV3Props } from "./CommandPaletteV3.js";

// ── v3 chrome contract (2026-05-16 redesign — Aurora + Night-Drive) ──
export { GradientBanner, GRADIENT_VARIANT_COUNT } from "./GradientBanner.js";
export type { GradientBannerProps, BannerState } from "./GradientBanner.js";

export { ModeCycle, MODE_ORDER } from "./ModeCycle.js";
export type { ModeCycleProps, AgentMode } from "./ModeCycle.js";

export { ProviderStrip } from "./ProviderStrip.js";
export type { ProviderStripProps } from "./ProviderStrip.js";

// ── v3 typed-slash autosuggest + slash-result card (2026-05-16) ──────
// TypedSlashPanel surfaces a panel ABOVE the composer when the draft
// starts with `/`. SystemMessageCard renders the result of a slash
// dispatch with a distinct gutter so it doesn't read as a user message.
export { TypedSlashPanel, draftIsExactSlashMatch } from "./TypedSlashPanel.js";
export type { TypedSlashPanelProps } from "./TypedSlashPanel.js";

export {
  SystemMessageCard,
  SLASH_RESULT_MARKER,
  formatSlashResultMessage,
  parseSlashResultMessage,
} from "./SystemMessageCard.js";
export type { SystemMessageCardProps, SlashResultPayload } from "./SystemMessageCard.js";
