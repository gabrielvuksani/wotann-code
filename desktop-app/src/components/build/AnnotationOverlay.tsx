/**
 * AnnotationOverlay — Round 63 RE recommendation #1.
 *
 * Transparent layer rendered on top of an iframe live preview. Captures
 * a click + free-text instruction and emits a BrowserAnnotation-shaped
 * payload via the `onAnnotate` callback. The parent BuildPanel /
 * BrowsePanel owns the AnnotationSession instance and persists.
 *
 * Codex / Antigravity / Cursor 3 Design Mode all converged on this UX
 * in 2026 — the user clicks an element and types "move this up" or
 * "bolder", and the agent absorbs the annotated coordinates as
 * actionable instructions.
 *
 * QB#7 per-mount state. No module-globals, no singletons.
 */

import { useCallback, useState, type ReactElement, type MouseEvent } from "react";

export interface OverlayAnnotation {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly instruction: string;
}

interface AnnotationOverlayProps {
  readonly tabId: string;
  readonly width: number;
  readonly height: number;
  readonly annotations: readonly OverlayAnnotation[];
  readonly onAnnotate: (input: {
    readonly tabId: string;
    readonly x: number;
    readonly y: number;
    readonly w: number;
    readonly h: number;
    readonly instruction: string;
  }) => void;
}

interface PendingPin {
  readonly x: number;
  readonly y: number;
}

export function AnnotationOverlay(props: AnnotationOverlayProps): ReactElement {
  const [pending, setPending] = useState<PendingPin | null>(null);
  const [draftText, setDraftText] = useState<string>("");

  const handleClick = useCallback((e: MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    setPending({ x: e.clientX - rect.left, y: e.clientY - rect.top });
    setDraftText("");
  }, []);

  const submit = useCallback(() => {
    if (!pending || draftText.trim().length === 0) return;
    props.onAnnotate({
      tabId: props.tabId,
      x: pending.x,
      y: pending.y,
      w: 24,
      h: 24,
      instruction: draftText.trim(),
    });
    setPending(null);
    setDraftText("");
  }, [pending, draftText, props]);

  return (
    <div
      onClick={handleClick}
      style={{
        position: "absolute",
        inset: 0,
        width: props.width,
        height: props.height,
        pointerEvents: "auto",
        cursor: "crosshair",
      }}
    >
      {props.annotations.map((a, idx) => (
        <div
          key={a.id}
          title={a.instruction}
          style={{
            position: "absolute",
            left: a.x,
            top: a.y,
            width: a.w,
            height: a.h,
            background: "rgba(255, 80, 80, 0.85)",
            color: "white",
            borderRadius: "50%",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            fontSize: 12,
            fontWeight: 600,
          }}
        >
          {idx + 1}
        </div>
      ))}
      {pending ? (
        <div
          onClick={(e) => e.stopPropagation()}
          style={{
            position: "absolute",
            left: pending.x,
            top: pending.y,
            background: "rgba(20, 20, 20, 0.95)",
            color: "white",
            padding: 8,
            borderRadius: 4,
            display: "flex",
            gap: 4,
          }}
        >
          <input
            autoFocus
            value={draftText}
            onChange={(e) => setDraftText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") submit();
              if (e.key === "Escape") setPending(null);
            }}
            placeholder="e.g. move this up"
            style={{ background: "transparent", color: "white", border: "1px solid #555", padding: 4 }}
          />
          <button onClick={submit} type="button">add</button>
        </div>
      ) : null}
    </div>
  );
}
