/**
 * AgentStatusTail — V9 port of emdash's `task-sidebar-agent-status.tsx`.
 *
 * Per-task tail that collapses three orthogonal states into one glyph:
 *
 *   (a) bootstrapping   → debounced (500 ms) spinner; never flashes on
 *                         fast paths
 *   (b) active status   → coloured indicator + label
 *                         (running / idle / awaiting / error / completed)
 *   (c) otherwise       → relative-time fallback ("just now", "3m ago",
 *                         "1h ago", "yesterday")
 *
 * DESIGN NOTES
 *   - Pure functional component. Props are readonly, output is memoized
 *     where it matters (RelativeTime label derivation).
 *   - No new dependencies. Spinner and clock helpers live inline so this
 *     file can be dropped in without touching any other file.
 *   - Styling follows FleetDashboard's inline-style + CSS-variable
 *     convention (the project's Tailwind setup is shared, but the fleet
 *     subtree intentionally uses inline tokens for predictable theming).
 *   - Colour hexes are emdash's defaults; CSS variables override when
 *     present so themes can re-skin without code changes.
 *
 * TESTING
 *   Tests are deferred: `desktop-app` ships vitest but NOT
 *   `@testing-library/react` or JSDOM (see package.json). Adding RTL +
 *   jsdom would violate the "no new deps" constraint. The pure helper
 *   `formatRelativeTime` and the spinner CSS keyframes are still small
 *   and inspectable; they can be promoted to a sibling `.test.ts` once a
 *   DOM-capable test runner lands in this package.
 */

import { useEffect, useMemo, useState, memo, type ReactElement } from "react";

import { useDelayedBoolean } from "../../hooks/useDelayedBoolean";

// ── Types ───────────────────────────────────────────────────

export type AgentStatusKind =
  | "idle"
  | "running"
  | "awaiting"
  | "error"
  | "completed";

export interface AgentStatusTailProps {
  /**
   * True while the task is being provisioned (cloning workspace,
   * starting daemon, etc). Debounced by 500 ms so quick paths never
   * flash a spinner.
   */
  readonly isBootstrapping: boolean;
  /**
   * Current agent status, or `null` when the agent is dormant. When
   * `null` the component falls back to the relative timestamp.
   */
  readonly agentStatus: AgentStatusKind | null;
  /**
   * Epoch ms of the last update. Used only when `agentStatus` is null
   * AND bootstrapping has settled. `null` renders nothing.
   */
  readonly updatedAt: number | null;
  /** Visual scale. Defaults to `md`. */
  readonly size?: "sm" | "md";
}

// ── Component ───────────────────────────────────────────────

function AgentStatusTailImpl({
  isBootstrapping,
  agentStatus,
  updatedAt,
  size = "md",
}: AgentStatusTailProps): ReactElement | null {
  const delayedBootstrapping = useDelayedBoolean(isBootstrapping, 500);
  const dim = size === "sm" ? 14 : 18;

  // (a) Bootstrapping wins over everything once the debounce trips.
  if (delayedBootstrapping) {
    return <Spinner size={dim} title="Creating task workspace…" />;
  }

  // (b) Active agent status. `idle` is treated as "nothing to show"
  // exactly like emdash's AgentStatusIndicator.
  if (agentStatus && agentStatus !== "idle") {
    const palette = STATUS_PALETTE[agentStatus];
    return (
      <span
        role="status"
        aria-label={palette.label}
        title={palette.label}
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 6,
          fontFamily: "var(--font-mono, ui-monospace, monospace)",
          fontSize: size === "sm" ? 11 : 12,
          color: "var(--color-text-secondary, #888)",
        }}
      >
        <span
          aria-hidden
          style={{
            width: size === "sm" ? 6 : 8,
            height: size === "sm" ? 6 : 8,
            borderRadius: "999px",
            background: palette.fill,
            border: `1px solid ${palette.border}`,
            flexShrink: 0,
          }}
        />
        <span>{palette.label}</span>
      </span>
    );
  }

  // (c) Fallback: relative time. Bail to null if we have no anchor.
  if (updatedAt === null) {
    return null;
  }

  return <RelativeTime value={updatedAt} compact={size === "sm"} />;
}

export const AgentStatusTail = memo(AgentStatusTailImpl);

// ── RelativeTime helper (inline) ────────────────────────────

interface RelativeTimeProps {
  readonly value: number;
  readonly compact?: boolean;
}

function RelativeTime({ value, compact }: RelativeTimeProps): ReactElement {
  // Re-derive label every 30 s so "just now" decays to "1m ago" without
  // requiring an external store. Unmount cleans up the interval.
  const [now, setNow] = useState<number>(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);

  const label = useMemo(
    () => formatRelativeTime(value, now),
    [value, now],
  );

  return (
    <span
      title={new Date(value).toLocaleString()}
      style={{
        fontFamily: "var(--font-mono, ui-monospace, monospace)",
        fontSize: compact ? 11 : 12,
        color: "var(--color-text-tertiary, #999)",
        paddingRight: 4,
      }}
    >
      {label}
    </span>
  );
}

// ── Spinner (inline, no deps) ───────────────────────────────

const SPINNER_KEYFRAMES_ID = "wotann-agent-status-tail-spin";

function Spinner({
  size,
  title,
}: {
  readonly size: number;
  readonly title: string;
}): ReactElement {
  // Inject the keyframes once per document. Safe to call from each
  // mount — `getElementById` short-circuits subsequent inserts.
  useEffect(() => {
    if (typeof document === "undefined") return;
    if (document.getElementById(SPINNER_KEYFRAMES_ID)) return;
    const style = document.createElement("style");
    style.id = SPINNER_KEYFRAMES_ID;
    style.textContent =
      "@keyframes wotann-status-tail-spin { to { transform: rotate(360deg); } }";
    document.head.appendChild(style);
  }, []);

  return (
    <span
      role="status"
      aria-label={title}
      title={title}
      style={{
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        width: size,
        height: size,
      }}
    >
      <span
        aria-hidden
        style={{
          width: size - 4,
          height: size - 4,
          border: "2px solid var(--color-text-tertiary, #aaa)",
          borderTopColor: "transparent",
          borderRadius: "999px",
          animation: "wotann-status-tail-spin 0.8s linear infinite",
        }}
      />
    </span>
  );
}

// ── Pure helpers ────────────────────────────────────────────

interface StatusPaletteEntry {
  readonly label: string;
  readonly fill: string;
  readonly border: string;
}

const STATUS_PALETTE: Readonly<Record<Exclude<AgentStatusKind, "idle">, StatusPaletteEntry>> = {
  running: {
    label: "Running",
    fill: "var(--color-info-soft, #bfdbfe)",
    border: "var(--color-info, #3b82f6)",
  },
  awaiting: {
    label: "Awaiting input",
    fill: "var(--color-warning-soft, #fde68a)",
    border: "var(--color-warning, #f59e0b)",
  },
  error: {
    label: "Error",
    fill: "var(--color-error-soft, #fecaca)",
    border: "var(--color-error, #ef4444)",
  },
  completed: {
    label: "Completed",
    fill: "var(--color-success-soft, #bbf7d0)",
    border: "var(--color-success, #22c55e)",
  },
};

/**
 * Format an epoch-ms timestamp as a short relative-time string.
 *
 * Buckets:
 *   < 45s         → "just now"
 *   < 60m         → "{n}m ago"
 *   < 24h         → "{n}h ago"
 *   < 7d          → "{n}d ago"
 *   otherwise     → "{n}w ago"
 *
 * Future timestamps clamp to "just now" — we never render negative ages.
 */
export function formatRelativeTime(value: number, now: number): string {
  const deltaMs = Math.max(0, now - value);
  const seconds = Math.floor(deltaMs / 1000);
  if (seconds < 45) return "just now";

  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;

  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;

  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;

  const weeks = Math.floor(days / 7);
  return `${weeks}w ago`;
}
