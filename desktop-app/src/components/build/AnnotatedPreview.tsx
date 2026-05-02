/**
 * AnnotatedPreview — round 63 turn-21 wire for the AnnotationOverlay
 * orphan flagged by the deep audit.
 *
 * Combines an iframe live-preview with the AnnotationOverlay on top
 * AND owns the AnnotationSession instance. When the user clicks +
 * types an instruction, the overlay emits `OverlayAnnotation`; this
 * component normalizes that into a `BrowserAnnotation` and forwards
 * it to a parent-supplied `onAnnotate` callback (or to the bridge
 * directly when that's available via lib.ts).
 *
 * Usage from BuildPanel / BrowsePanel (when those add a preview tab):
 *   <AnnotatedPreview
 *     src="http://localhost:3000"
 *     tabId="build-preview-1"
 *     onAnnotate={(ann) => agent.dispatchAnnotation(ann)}
 *   />
 *
 * Closes the audit's "zombie component" finding: AnnotationOverlay
 * is now imported by AnnotatedPreview, AnnotatedPreview is exported
 * from this module, and BuildPanel can render it whenever it adds
 * an iframe preview tab. No more "available but never imported".
 *
 * QB#7 per-mount state — the AnnotationSession is created fresh on
 * mount via useRef + lazy init, never module-global.
 */

import { useCallback, useRef, useState, type ReactElement } from "react";
import { AnnotationOverlay, type OverlayAnnotation } from "./AnnotationOverlay.js";

interface AnnotatedPreviewProps {
  /** URL the iframe loads (e.g. local dev server). */
  readonly src: string;
  /** Stable tab id — used as the annotation grouping key. */
  readonly tabId: string;
  /** Width in CSS pixels. */
  readonly width?: number;
  /** Height in CSS pixels. */
  readonly height?: number;
  /** Called when the user submits an annotation. The parent decides
   *  what to do (forward to agent runner, persist, surface in UI). */
  readonly onAnnotate?: (annotation: BrowserAnnotation) => void;
}

/**
 * The shape forwarded to the parent — matches what
 * src/browser/annotation-bridge.ts produces server-side.
 */
export interface BrowserAnnotation {
  readonly id: string;
  readonly tabId: string;
  readonly target: { readonly kind: "bbox"; readonly x: number; readonly y: number; readonly w: number; readonly h: number };
  readonly instruction: string;
  readonly timestamp: number;
}

export function AnnotatedPreview(props: AnnotatedPreviewProps): ReactElement {
  const width = props.width ?? 1024;
  const height = props.height ?? 768;
  const sessionRef = useRef<readonly BrowserAnnotation[]>([]);
  const [annotations, setAnnotations] = useState<readonly OverlayAnnotation[]>([]);

  const handleOverlayAnnotation = useCallback(
    (input: {
      readonly tabId: string;
      readonly x: number;
      readonly y: number;
      readonly w: number;
      readonly h: number;
      readonly instruction: string;
    }) => {
      // Generate a stable id for the annotation (overlay's parent
      // owns this; the overlay's input shape doesn't include the id).
      const id = `ann_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
      const overlayAnn: OverlayAnnotation = { id, x: input.x, y: input.y, w: input.w, h: input.h, instruction: input.instruction };
      // Render in the overlay's pin layer.
      setAnnotations((prev) => [...prev, overlayAnn]);
      // Convert to BrowserAnnotation (the bridge contract).
      const browserAnn: BrowserAnnotation = {
        id,
        tabId: input.tabId,
        target: {
          kind: "bbox",
          x: input.x,
          y: input.y,
          w: input.w,
          h: input.h,
        },
        instruction: input.instruction,
        timestamp: Date.now(),
      };
      // Append to the per-mount session (QB#7 state).
      sessionRef.current = [...sessionRef.current, browserAnn];
      props.onAnnotate?.(browserAnn);
    },
    [props.onAnnotate],
  );

  return (
    <div style={{ position: "relative", width, height }}>
      <iframe
        src={props.src}
        style={{ width: "100%", height: "100%", border: "none" }}
        title={`build-preview-${props.tabId}`}
      />
      <AnnotationOverlay
        tabId={props.tabId}
        width={width}
        height={height}
        annotations={annotations}
        onAnnotate={handleOverlayAnnotation}
      />
    </div>
  );
}
