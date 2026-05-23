import { useMemo } from "react";
import type { CanvasProps } from "../../lib/canvas-registry";
import { InvalidPayload } from "./CanvasFallback";
import {
  buildA2UISandboxHtml,
  parseA2UISurfaceUpdate,
} from "../../../../src/design/a2ui";

export function A2UILiveCanvas({ data, blockId }: CanvasProps) {
  const parsed = useMemo(() => parseA2UISurfaceUpdate(data), [data]);
  const srcDoc = useMemo(() => {
    if (!parsed.ok) return null;
    return buildA2UISandboxHtml(parsed.message.surface);
  }, [parsed]);

  if (!parsed.ok || srcDoc === null) {
    return (
      <InvalidPayload
        canvasLabel="A2UI Live Canvas"
        reason={parsed.issues.map((issue) => `${issue.code}: ${issue.message}`).join("; ")}
        data={data}
      />
    );
  }

  return (
    <div
      className="liquid-glass"
      data-glass-tier="subtle"
      data-a2ui-live-canvas={blockId}
      style={{
        borderRadius: "var(--radius-lg, 14px)",
        overflow: "hidden",
        border: "1px solid var(--border-subtle)",
        margin: "var(--space-sm) 0",
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          padding: "var(--space-xs) var(--space-sm)",
          borderBottom: "1px solid var(--border-subtle)",
          color: "var(--color-text-secondary)",
          fontSize: "var(--font-size-xs)",
          fontWeight: 600,
        }}
      >
        <span>{parsed.message.surface.title ?? parsed.message.surface.id}</span>
        <span style={{ color: "var(--color-text-muted)", fontWeight: 400 }}>A2UI</span>
      </div>
      <iframe
        title={parsed.message.surface.title ?? parsed.message.surface.id}
        sandbox="allow-scripts"
        srcDoc={srcDoc}
        style={{
          width: "100%",
          minHeight: 420,
          border: "none",
          display: "block",
          background: "var(--bg-base)",
        }}
      />
    </div>
  );
}

export default A2UILiveCanvas;
