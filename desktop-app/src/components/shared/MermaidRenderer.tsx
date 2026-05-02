/**
 * Mermaid Renderer — Task 4.
 *
 * Lazily attempts to load the `mermaid` library; if it isn't installed
 * (or fails to import for any reason) the component falls back to
 * showing the raw mermaid source inside a code block. This keeps the
 * surface honest: every rendered diagram is real, every fallback is a
 * visible code block — never a silent failure.
 *
 * Lazy import note:
 *   We DO NOT do `import mermaid from "mermaid"` at module level. Doing
 *   so would force the library into the entry chunk even when no one
 *   renders a diagram, which violates the V9 chunk-budget guard. The
 *   import is fired in an effect inside the component, so a route that
 *   never mounts a MermaidRenderer pays zero bytes.
 *
 * Security:
 *   The mermaid library renders SVG with its `securityLevel: "strict"`
 *   profile, but we ALSO pass the produced SVG through SafeHtml /
 *   DOMPurify before mounting. Defense in depth — neither layer alone
 *   is the trust boundary.
 */

import { useEffect, useId, useRef, useState } from "react";
import { SafeHtml } from "./SafeHtml";
import { color } from "../../design/tokens.generated";

// ── Types ───────────────────────────────────────────────

export interface MermaidRendererProps {
  /** The mermaid diagram source. Required, can be any mermaid syntax. */
  readonly content: string;
  /** Optional className for the wrapper div. */
  readonly className?: string;
  /** Optional aria-label override (defaults to "Mermaid diagram"). */
  readonly ariaLabel?: string;
  /**
   * If true, force-render via the fallback code block even if the
   * library is available. Useful for tests / dev "show source" toggle.
   */
  readonly forceFallback?: boolean;
}

type RenderState =
  | { readonly kind: "loading" }
  | { readonly kind: "rendered"; readonly svg: string }
  | { readonly kind: "fallback"; readonly reason: string };

// ── Mermaid loader (cached per page) ────────────────────

interface MermaidApi {
  readonly render: (id: string, src: string) => Promise<{ svg: string }>;
  readonly initialize?: (config: Record<string, unknown>) => void;
}

let cachedMermaid: MermaidApi | null | undefined; // undefined = not tried yet

async function loadMermaid(): Promise<MermaidApi | null> {
  if (cachedMermaid !== undefined) return cachedMermaid;
  try {
    // eslint-disable-next-line @typescript-eslint/ban-ts-comment
    // @ts-ignore — mermaid is an optional peer dep; the fallback path
    // catches the resolution failure and renders raw source instead.
    const mod = (await import(/* @vite-ignore */ "mermaid")) as { default?: unknown } & Record<string, unknown>;
    const candidate = (mod.default ?? mod) as MermaidApi;
    if (typeof candidate?.render !== "function") {
      cachedMermaid = null; return null;
    }
    candidate.initialize?.({ startOnLoad: false, theme: "dark", securityLevel: "strict" });
    cachedMermaid = candidate;
    return candidate;
  } catch {
    cachedMermaid = null;
    return null;
  }
}

// ── Component ───────────────────────────────────────────

export function MermaidRenderer({
  content,
  className,
  ariaLabel,
  forceFallback,
}: MermaidRendererProps) {
  const reactId = useId();
  const [state, setState] = useState<RenderState>({ kind: "loading" });
  const cancelledRef = useRef(false);

  useEffect(() => {
    cancelledRef.current = false;
    if (forceFallback) {
      setState({ kind: "fallback", reason: "forced fallback" });
      return () => { cancelledRef.current = true; };
    }

    if (!content.trim()) {
      setState({ kind: "fallback", reason: "empty content" });
      return () => { cancelledRef.current = true; };
    }

    setState({ kind: "loading" });
    void (async () => {
      const mermaid = await loadMermaid();
      if (cancelledRef.current) return;
      if (!mermaid) {
        setState({ kind: "fallback", reason: "mermaid not installed — showing source" });
        return;
      }
      try {
        const safeId = `mermaid-${reactId.replace(/[^a-zA-Z0-9_-]/g, "_")}`;
        const { svg } = await mermaid.render(safeId, content);
        if (cancelledRef.current) return;
        setState({ kind: "rendered", svg });
      } catch (err) {
        if (cancelledRef.current) return;
        const message = err instanceof Error ? err.message : "render failed";
        setState({ kind: "fallback", reason: `mermaid render error: ${message}` });
      }
    })();
    return () => { cancelledRef.current = true; };
  }, [content, forceFallback, reactId]);

  const wrapperStyle: React.CSSProperties = {
    background: color("surface"),
    border: "1px solid var(--border-subtle)",
    borderRadius: "var(--radius-md)",
    padding: 12,
    overflow: "auto",
    maxWidth: "100%",
  };

  if (state.kind === "loading") {
    return (
      <div role="status" aria-label={ariaLabel ?? "Loading mermaid diagram"} className={className} style={wrapperStyle}>
        <span style={{ fontSize: 12, color: "var(--color-text-muted)" }}>Rendering diagram…</span>
      </div>
    );
  }

  if (state.kind === "rendered") {
    // Pass SVG through SafeHtml — DOMPurify strips any unexpected
    // attributes / handlers as a second line of defense beyond mermaid's
    // own securityLevel: "strict" rendering profile.
    return (
      <SafeHtml
        html={state.svg}
        as="div"
        className={className}
        style={wrapperStyle}
        role="img"
        aria-label={ariaLabel ?? "Mermaid diagram"}
      />
    );
  }

  // Honest fallback — show the raw source inside a code block.
  return (
    <div role="region" aria-label={ariaLabel ?? "Mermaid diagram (fallback)"} className={className} style={wrapperStyle}>
      <div style={{ fontSize: 10, color: "var(--color-text-muted)", marginBottom: 6, fontFamily: "var(--font-mono)" }}>
        ⚠ {state.reason}
      </div>
      <pre style={{ margin: 0, fontFamily: "var(--font-mono)", fontSize: 12, color: "var(--color-text-primary)", whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
        <code>{content}</code>
      </pre>
    </div>
  );
}
