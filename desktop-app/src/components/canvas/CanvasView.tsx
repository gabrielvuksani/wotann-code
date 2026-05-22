/**
 * A2UI Canvas — Agent-to-User Interface visual workspace.
 * The agent renders interactive HTML/CSS/JS content via a declarative protocol.
 * All content is sandboxed in an iframe with strict CSP for security.
 *
 * Protocol (from OpenClaw A2UI pattern):
 * - Agent sends: { action: "surfaceUpdate", surface: { id, html, css, scripts, dataModel } }
 * - Canvas renders in sandboxed iframe
 * - Data model updates via postMessage (no full re-render)
 *
 * Use cases: dashboards (45%), interactive forms (30%), monitors (15%), calculators (10%)
 */

import { useState, useRef, useCallback, useEffect } from "react";
import { useStore } from "../../store";
import { EmptyState } from "../shared/ErrorState";
import { color } from "../../design/tokens.generated";
import {
  buildA2UISandboxHtml,
  parseA2UIMessage,
  type A2UISurface,
  type A2UIMessage,
  type A2UIIssue,
} from "../../../../src/design/a2ui";

declare global {
  interface Window {
    __wotannCanvas?: {
      readonly dispatch: (message: unknown) => { readonly ok: boolean; readonly issues: readonly A2UIIssue[] };
      readonly addSurface: (surface: A2UISurface) => { readonly ok: boolean; readonly issues: readonly A2UIIssue[] };
      readonly updateDataModel: (
        surfaceId: string,
        patch: Readonly<Record<string, unknown>>,
      ) => { readonly ok: boolean; readonly issues: readonly A2UIIssue[] };
    };
  }
}

export function CanvasView() {
  const [surfaces, setSurfaces] = useState<readonly A2UISurface[]>([]);
  const [activeSurfaceId, setActiveSurfaceId] = useState<string | null>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const engineConnected = useStore((s) => s.engineConnected);

  const activeSurface = surfaces.find((s) => s.id === activeSurfaceId) ?? surfaces[0] ?? null;

  const addSurface = useCallback((surface: A2UISurface) => {
    setSurfaces((prev) => {
      const existing = prev.findIndex((s) => s.id === surface.id);
      if (existing >= 0) {
        return prev.map((s, i) => (i === existing ? surface : s));
      }
      return [...prev, surface];
    });
    setActiveSurfaceId(surface.id);
  }, []);

  const updateDataModel = useCallback((surfaceId: string, patch: Readonly<Record<string, unknown>>) => {
    setSurfaces((prev) =>
      prev.map((s) =>
        s.id === surfaceId
          ? { ...s, dataModel: { ...s.dataModel, ...patch }, updatedAt: Date.now() }
          : s,
      ),
    );
    iframeRef.current?.contentWindow?.postMessage(
      { type: "wotann:a2ui:dataModelPatch", surfaceId, patch },
      "*",
    );
  }, []);

  const dispatchA2UI = useCallback((raw: unknown) => {
    const parsed = parseA2UIMessage(raw);
    if (!parsed.ok) {
      console.error("[a2ui] rejected message", parsed.issues);
      return { ok: false, issues: parsed.issues };
    }
    const message: A2UIMessage = parsed.message;
    if (message.action === "surfaceUpdate") {
      addSurface(message.surface);
    } else if (message.action === "dataModelPatch") {
      updateDataModel(message.surfaceId, message.patch);
    } else {
      setSurfaces((prev) => prev.filter((s) => s.id !== message.surfaceId));
      if (activeSurfaceId === message.surfaceId) setActiveSurfaceId(null);
    }
    return { ok: true, issues: parsed.issues };
  }, [activeSurfaceId, addSurface, updateDataModel]);

  useEffect(() => {
    window.__wotannCanvas = {
      dispatch: dispatchA2UI,
      addSurface: (surface) => dispatchA2UI({ action: "surfaceUpdate", surface }),
      updateDataModel: (surfaceId, patch) =>
        dispatchA2UI({ action: "dataModelPatch", surfaceId, patch }),
    };
    const listener = (event: Event) => {
      if (isCustomEvent(event)) dispatchA2UI(event.detail);
    };
    window.addEventListener("wotann:a2ui", listener);
    return () => {
      window.removeEventListener("wotann:a2ui", listener);
      delete window.__wotannCanvas;
    };
  }, [dispatchA2UI]);

  // Remove a surface
  const removeSurface = useCallback((id: string) => {
    setSurfaces((prev) => prev.filter((s) => s.id !== id));
    if (activeSurfaceId === id) {
      setActiveSurfaceId(null);
    }
  }, [activeSurfaceId]);

  if (!activeSurface) {
    return (
      <div className="h-full flex flex-col" style={{ background: "var(--color-bg-primary)" }}>
        <div className="flex items-center justify-between px-4 py-3" style={{ borderBottom: "1px solid var(--border-subtle)" }}>
          <div>
            <h2 style={{ fontSize: "var(--font-size-lg)", fontWeight: 600, color: "var(--color-text-primary)" }}>Canvas</h2>
            <p style={{ fontSize: "var(--font-size-xs)", color: "var(--color-text-muted)" }}>Agent-rendered visual workspace</p>
          </div>
        </div>
        <div className="flex-1 flex items-center justify-center">
          <EmptyState
            title="No canvas active"
            message={engineConnected
              ? "Agent A2UI surface updates will appear here"
              : "Connect to the engine to use Canvas"}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="h-full flex flex-col" style={{ background: "var(--color-bg-primary)" }}>
      {/* Tab bar for multiple surfaces */}
      <div className="flex items-center shrink-0" style={{ padding: "0 12px", borderBottom: "1px solid var(--border-subtle)", height: 36 }}>
        <div className="flex items-center gap-1 flex-1 overflow-x-auto">
          {surfaces.map((s) => (
            <button
              key={s.id}
              onClick={() => setActiveSurfaceId(s.id)}
              className="btn-press flex items-center gap-1.5 shrink-0"
              style={{
                padding: "4px 8px",
                borderRadius: "var(--radius-sm)",
                fontSize: "var(--font-size-xs)",
                fontWeight: activeSurfaceId === s.id ? 600 : 400,
                color: activeSurfaceId === s.id ? "var(--color-text-primary)" : "var(--color-text-muted)",
                background: activeSurfaceId === s.id ? "var(--bg-surface-active)" : "transparent",
                border: "none",
                cursor: "pointer",
              }}
            >
              {s.title ?? s.id}
              <span
                onClick={(e) => { e.stopPropagation(); removeSurface(s.id); }}
                style={{ fontSize: "var(--font-size-2xs)", color: "var(--color-text-ghost)", cursor: "pointer", padding: "0 2px" }}
                aria-label={`Close ${s.title ?? s.id}`}
              >
                x
              </span>
            </button>
          ))}
        </div>
      </div>

      {/* Sandboxed iframe renderer */}
      <div className="flex-1 min-h-0">
        <iframe
          ref={iframeRef}
          sandbox="allow-scripts"
          srcDoc={buildA2UISandboxHtml(activeSurface)}
          title={activeSurface.title ?? "Canvas surface"}
          style={{
            width: "100%",
            height: "100%",
            border: "none",
            background: `var(--bg-base, ${color("background")})`,
          }}
        />
      </div>
    </div>
  );
}

function isCustomEvent(event: Event): event is CustomEvent<unknown> {
  return "detail" in event;
}
