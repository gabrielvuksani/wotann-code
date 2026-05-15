/**
 * Cursor — one rendered virtual cursor.
 *
 * Renders an inline SVG arrow + a label pill. Both are positioned via
 * a single `translate3d` transform so the browser composites them on
 * the GPU and we avoid layout thrashing when many cursors move at once.
 *
 * Visual contract
 * ───────────────
 * - The arrow is a 16×16 viewBox glyph drawn in `color`. The fill is
 *   the cursor's session color; a 1.5px white stroke gives it
 *   contrast against any background (light + dark wallpapers).
 * - The pill sits to the lower-right of the tip (matching macOS &
 *   Windows label conventions) and shows `label` in white-on-color.
 * - On `action === "click"` we render a subtle expanding ring around
 *   the tip via a sibling absolutely-positioned div with a CSS
 *   keyframe. The ring is purely decorative and doesn't capture
 *   pointer events.
 *
 * pointer-events
 * ──────────────
 * The wrapper is `pointer-events: none` so the entire overlay window
 * is click-through. NONE of the children flip this back on — even
 * accidental focusable elements would steal input from the underlying
 * apps and break the "parallel agents on one desktop" demo.
 */

import { memo, type ReactElement } from "react";

import type { CursorFrame } from "./types";

interface CursorProps {
  readonly frame: CursorFrame;
}

/**
 * Per-action visual hint. Click and scroll trigger a brief ring; move
 * and hover render only the cursor. Kept as a function (not a static
 * map) so future actions can be branched on without violating the
 * exhaustiveness check at the call site.
 */
function ringClass(action: CursorFrame["action"]): string | null {
  switch (action) {
    case "click":
      return "wotann-cursor-ring wotann-cursor-ring--click";
    case "scroll":
      return "wotann-cursor-ring wotann-cursor-ring--scroll";
    case "move":
    case "hover":
      return null;
  }
}

function CursorImpl({ frame }: CursorProps): ReactElement {
  const { x, y, color, label, action } = frame;
  const displayLabel = label && label.length > 0 ? label : frame.sessionId.slice(0, 6);
  const ring = ringClass(action);

  // The wrapper uses `translate3d` to get a compositor layer; we
  // intentionally don't set `left`/`top` because per-frame
  // re-layout is more expensive than a transform change.
  return (
    <div
      style={{
        position: "absolute",
        left: 0,
        top: 0,
        transform: `translate3d(${x}px, ${y}px, 0)`,
        pointerEvents: "none",
        // Stack each cursor in its own paint context so they don't
        // re-paint each other on movement.
        willChange: "transform",
      }}
      aria-hidden="true"
    >
      {ring && (
        <div
          className={ring}
          style={{
            position: "absolute",
            left: -12,
            top: -12,
            width: 24,
            height: 24,
            borderRadius: "50%",
            border: `2px solid ${color}`,
            opacity: 0.7,
          }}
        />
      )}
      <svg
        width={20}
        height={20}
        viewBox="0 0 16 16"
        style={{ position: "absolute", left: 0, top: 0, display: "block" }}
      >
        {/* Classic North-West arrow with a white outline. The path
            point order is: tip → south-east-shaft → tail-right →
            tail-left → south-west-shaft → back to tip. */}
        <path
          d="M1 1 L1 12 L4.5 9 L7 14 L9 13 L7 8.5 L11 8 Z"
          fill={color}
          stroke="white"
          strokeWidth={1.2}
          strokeLinejoin="round"
        />
      </svg>
      <span
        style={{
          position: "absolute",
          left: 16,
          top: 14,
          padding: "2px 6px",
          fontSize: 11,
          fontWeight: 600,
          fontFamily:
            'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
          lineHeight: 1,
          color: "white",
          background: color,
          borderRadius: 6,
          boxShadow: "0 1px 2px rgba(0,0,0,0.35)",
          whiteSpace: "nowrap",
          // Re-affirm — the label inherits pointer-events: none from
          // the wrapper but defensively repeat to guard against
          // accidental future style changes.
          pointerEvents: "none",
        }}
      >
        {displayLabel}
      </span>
    </div>
  );
}

/**
 * Memoize on the full `frame` object — interpolation produces a NEW
 * frame each tick when (and only when) any field changes, so
 * referential equality is the correct comparator here. memo() avoids
 * re-rendering cursors whose position didn't change this frame.
 */
export const Cursor = memo(CursorImpl);
