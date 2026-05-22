/**
 * WidthAwareLayout — terminal-viewport subscription primitive for v3.
 *
 * Why a dedicated component instead of inline `process.stdout.columns`
 * reads (which is what v2 does in each component): v3 explicitly
 * supports mid-session resize. When a user drags the terminal window
 * wider, every component that participates in the layout decision
 * needs to re-render against the new width. The v2 pattern only
 * picked up the new width on the next render trigger from another
 * source (a new message, a theme cycle), which led to noticeable
 * lag during resize.
 *
 * Design contract:
 *   - Single `useEffect` per app — subscribes once at the top of the
 *     tree, debounces by 16ms (one frame) so a rapid drag doesn't
 *     trigger 200 React renders.
 *   - Returns the live numeric width, row count, AND the classified
 *     breakpoint so consumers don't recompute `classifyWidth` on
 *     every render or guess viewport height.
 *   - SSR-safe — falls back to 80 cols when `process.stdout` isn't a
 *     TTY (tests, CI, pipes).
 *   - The hook returns a stable object identity per width-change so
 *     `React.memo` predicates can compare by reference.
 *
 * The default `WidthAwareLayout` component just renders its children;
 * its role is to provide the context that `useTerminalWidth` reads.
 */

import React, { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import { classifyWidth, type WidthBreakpoint } from "../../capability-tier.js";

export interface TerminalWidthState {
  /** Live column count. Updates on resize, debounced to 16ms. */
  readonly columns: number;
  /** Live row count. Updates on resize, debounced to 16ms. */
  readonly rows: number;
  /** Classified breakpoint — coarse `wide`/`standard`/`narrow`/`tight`. */
  readonly breakpoint: WidthBreakpoint;
}

const FALLBACK_WIDTH = 80;
const FALLBACK_ROWS = 24;
const DEBOUNCE_MS = 16;

function readWidth(): number {
  const live = process.stdout?.columns;
  if (typeof live === "number" && Number.isFinite(live) && live > 0) {
    return Math.floor(live);
  }
  return FALLBACK_WIDTH;
}

function readRows(): number {
  const live = process.stdout?.rows;
  if (typeof live === "number" && Number.isFinite(live) && live > 0) {
    return Math.floor(live);
  }
  return FALLBACK_ROWS;
}

function buildState(columns: number, rows: number): TerminalWidthState {
  return Object.freeze({
    columns,
    rows,
    breakpoint: classifyWidth(columns),
  });
}

const TerminalWidthContext = createContext<TerminalWidthState>(
  buildState(FALLBACK_WIDTH, FALLBACK_ROWS),
);

export interface WidthAwareLayoutProps {
  readonly children: React.ReactNode;
  /**
   * Optional override — when provided, the context is pinned to this
   * width and never subscribes to stdout. Used in tests so snapshots
   * are deterministic without monkey-patching `process.stdout`.
   */
  readonly overrideColumns?: number;
  /**
   * Optional row override. Used by tests to force a small transcript
   * viewport without monkey-patching `process.stdout`.
   */
  readonly overrideRows?: number;
}

export function WidthAwareLayout({
  children,
  overrideColumns,
  overrideRows,
}: WidthAwareLayoutProps): React.ReactElement {
  // Initial viewport — read once at mount so the first paint is correct.
  // If overrides are supplied, pin them and skip the subscription.
  const initial = useMemo(
    () =>
      buildState(
        typeof overrideColumns === "number" ? overrideColumns : readWidth(),
        typeof overrideRows === "number" ? overrideRows : readRows(),
      ),
    [overrideColumns, overrideRows],
  );
  const [state, setState] = useState<TerminalWidthState>(initial);
  const debounceRef = useRef<NodeJS.Timeout | null>(null);

  useEffect(() => {
    if (typeof overrideColumns === "number" || typeof overrideRows === "number") {
      // Pinned mode — no subscription. Update only if the override changes.
      setState(
        buildState(
          typeof overrideColumns === "number" ? overrideColumns : readWidth(),
          typeof overrideRows === "number" ? overrideRows : readRows(),
        ),
      );
      return undefined;
    }
    const handler = (): void => {
      if (debounceRef.current !== null) {
        clearTimeout(debounceRef.current);
      }
      debounceRef.current = setTimeout(() => {
        const nextColumns = readWidth();
        const nextRows = readRows();
        // Only update state when the width actually changed — avoids
        // re-render storms when stdout fires a resize event without a
        // real geometry change (some terminals do this on focus).
        setState((prev) =>
          prev.columns === nextColumns && prev.rows === nextRows
            ? prev
            : buildState(nextColumns, nextRows),
        );
      }, DEBOUNCE_MS);
    };
    const stdout = process.stdout;
    // In SSR / CI / pipe contexts, stdout may not be an EventEmitter.
    // Guard the `on` call so we never throw at mount.
    if (typeof stdout?.on === "function") {
      stdout.on("resize", handler);
    }
    return () => {
      if (debounceRef.current !== null) {
        clearTimeout(debounceRef.current);
        debounceRef.current = null;
      }
      if (typeof stdout?.off === "function") {
        stdout.off("resize", handler);
      }
    };
  }, [overrideColumns, overrideRows]);

  return <TerminalWidthContext.Provider value={state}>{children}</TerminalWidthContext.Provider>;
}

/**
 * Subscribe to the live terminal width from inside any v3 component.
 * Returns a frozen TerminalWidthState — components destructure
 * `columns` and `breakpoint` directly.
 *
 * Performance note: the context value identity is stable per
 * width-change. `React.memo` predicates that compare by reference
 * will skip re-renders when the breakpoint hasn't changed but the
 * raw column count has — wrap the consumer in `useMemo` on
 * `breakpoint` if that's the desired behaviour.
 */
export function useTerminalWidth(): TerminalWidthState {
  return useContext(TerminalWidthContext);
}
