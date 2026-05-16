/**
 * Composer — v3 chrome-contract evolution.
 *
 * Per the 2026-05-16 redesign: the composer is now BORDERLESS. The
 * rounded-corner box (`╭...╯`) that wrapped the input + status in the
 * v3-original design is gone. The status row also no longer lives inside
 * the composer — it renders at the bottom of the screen as a separate
 * row owned by `AppV3`. This component is a minimal passthrough that
 * lets the input area inherit the chrome-contract spacing (column-2
 * indent, no border).
 *
 * Backward-compat for tests: the `status` and `isStreaming` props are
 * still accepted but unused. Removing them entirely would require a
 * test-file sweep; the legacy props are accepted as no-ops so the
 * surface stays stable.
 */

import React from "react";
import { Box } from "ink";
import type { CapabilityProfile } from "../../capability-tier.js";

export interface ComposerProps {
  /** Input area — typically `<PromptInput />`. */
  readonly children: React.ReactNode;
  /**
   * Legacy `status` prop — accepted but NOT rendered. The chrome-
   * contract moved the status row out of the composer; AppV3 renders
   * `<StatusBar />` at the bottom directly. Kept here so existing test
   * call-sites still type-check.
   */
  readonly status?: React.ReactNode;
  /** Legacy streaming flag — accepted but unused. */
  readonly isStreaming?: boolean;
  /** Capability profile — accepted; reserved for future glyph variations. */
  readonly profile?: CapabilityProfile;
}

export function Composer({ children }: ComposerProps): React.ReactElement {
  return (
    <Box flexDirection="column" paddingX={0} paddingY={0}>
      <Box width="100%">{children}</Box>
    </Box>
  );
}
