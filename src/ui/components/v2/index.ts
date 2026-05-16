/**
 * v2 TUI shell barrel — re-exports the composer-frame redesign surfaces.
 *
 * The full design rationale lives at
 * `docs/audit-2026-05-15/tui-revamp-design.md` §3 Proposal C.
 *
 * Why a barrel: the v2 shell is opt-in (`WOTANN_TUI_V2=composer` or
 * `--tui-v2`). Mounting `<AppV2 />` from `src/index.ts` imports here
 * so the existing `<WotannApp />` import graph stays unchanged when
 * v2 is not selected.
 *
 * Nothing else in `src/ui/` may depend on this barrel today — the
 * legacy `App.tsx` deliberately ignores v2. Promotion is a separate
 * step once v2 has lived alongside v1 for a release cycle.
 */

export { AppV2 } from "./AppV2.js";
export type { AppV2Props } from "./AppV2.js";

export { HeroSplash } from "./HeroSplash.js";
export type { HeroSplashProps } from "./HeroSplash.js";

export { ComposerFrame } from "./ComposerFrame.js";
export type { ComposerFrameProps } from "./ComposerFrame.js";

export { StatusRow } from "./StatusRow.js";
export type { StatusRowProps } from "./StatusRow.js";

export { FooterHintLine } from "./FooterHintLine.js";
export type { FooterHintLineProps, FooterHintState } from "./FooterHintLine.js";

export { Transcript } from "./Transcript.js";
export type { TranscriptProps, TranscriptMessage } from "./Transcript.js";

export { TranscriptRow } from "./TranscriptRow.js";
export type { TranscriptRowProps, TranscriptRole } from "./TranscriptRow.js";

export { ToolCallRow } from "./ToolCallRow.js";
export type { ToolCallRowProps, ToolCallState } from "./ToolCallRow.js";

export { CodeBlock } from "./CodeBlock.js";
export type { CodeBlockProps } from "./CodeBlock.js";

export { CommandPaletteV2 } from "./CommandPaletteV2.js";
export type {
  CommandPaletteV2Props,
  V2PaletteEntry,
  V2PaletteSection,
} from "./CommandPaletteV2.js";
