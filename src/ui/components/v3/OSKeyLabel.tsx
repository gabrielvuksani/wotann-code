/**
 * OSKeyLabel — render an OS-aware keybind label in the v3 TUI.
 *
 * Why a dedicated component:
 *   - The footer + status bar + help overlay all need the same
 *     "Ctrl+P on Linux, ⌘P on macOS" decision; centralising it here
 *     means a single edit when we add Windows-specific bindings.
 *   - `useThemeTone` and `useOS` get applied uniformly so the colour
 *     and OS detection don't drift between callers.
 *
 * Two API surfaces:
 *
 *   1. **Canonical action mode** — pass `<OSKeyLabel action="quit" />`
 *      and the component looks up the binding from the central table
 *      in tokens-v3.ts. This is the preferred path; new keybinds get
 *      added there and the whole UI updates automatically.
 *
 *   2. **Explicit override mode** — pass `<OSKeyLabel mac="⌘Q" win="Alt+F4"
 *      linux="Ctrl+Q" />` when the action isn't in the canonical table
 *      (one-off composer hints, etc.). Both modes can coexist; an
 *      explicit override beats the action lookup.
 */

import React from "react";
import { Text } from "ink";
import { useThemeTone } from "../../theme/context.js";
import { detectOS, getKeyLabel, type ActionKey, type OSKind } from "../../theme/tokens-v3.js";

export interface OSKeyLabelProps {
  /** Canonical action (preferred). Looks up the keybind from tokens-v3. */
  readonly action?: ActionKey;
  /** Explicit override — macOS label. */
  readonly mac?: string;
  /** Explicit override — Windows label. */
  readonly win?: string;
  /** Explicit override — Linux label. */
  readonly linux?: string;
  /** OS override — defaults to `process.platform`. */
  readonly os?: OSKind;
  /** Render style — defaults to a dim foreground inside a square bracket. */
  readonly variant?: "muted" | "accent" | "plain";
  /** Optional caption rendered after the bracket (e.g. "to quit"). */
  readonly caption?: string;
}

function pickLabel(props: OSKeyLabelProps, os: OSKind): string {
  // Explicit per-OS overrides win over the action lookup so callers
  // can compose hybrid bindings without editing the central table.
  if (os === "darwin" && typeof props.mac === "string") return props.mac;
  if (os === "win32" && typeof props.win === "string") return props.win;
  if ((os === "linux" || os === "other") && typeof props.linux === "string") return props.linux;
  if (props.action !== undefined) return getKeyLabel(props.action, os);
  // Fall back to whichever override IS set — covers "mac-only hint" use.
  return props.mac ?? props.win ?? props.linux ?? "";
}

export function OSKeyLabel(props: OSKeyLabelProps): React.ReactElement {
  const { tone } = useThemeTone();
  const os = props.os ?? detectOS();
  const label = pickLabel(props, os);
  const variant = props.variant ?? "muted";

  // Color resolution: tone tokens for theme coherence, never raw hex.
  const labelColor =
    variant === "accent" ? tone.primary : variant === "plain" ? tone.text : tone.muted;
  const bracketColor = tone.border;
  const captionColor = tone.muted;

  return (
    <Text>
      <Text color={bracketColor}>[</Text>
      <Text color={labelColor} bold={variant === "accent"}>
        {label}
      </Text>
      <Text color={bracketColor}>]</Text>
      {typeof props.caption === "string" && props.caption.length > 0 && (
        <Text color={captionColor}> {props.caption}</Text>
      )}
    </Text>
  );
}
