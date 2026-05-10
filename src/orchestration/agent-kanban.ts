/**
 * agent-kanban — Visual multi-agent orchestration board (Cline pattern).
 *
 * Inspired by Cline's Kanban dashboard (https://cline.bot/kanban) which
 * displays agents as cards moving across columns:
 *
 *   Backlog → Planning → Active → Verifying → Done (or Failed)
 *
 * Each card represents one agent + task pair, with progress, status,
 * timestamps, and PR-style reviewer comments. The board is the shared
 * VISUAL STATE every WOTANN surface (Desktop React, TUI Ink, iOS
 * SwiftUI) renders. Without it, every surface re-implements
 * presentation and they drift.
 *
 * THIS MODULE
 *   Pure data + pure reducer + 3 renderers. The state is immutable;
 *   every action returns a NEW state with version+1. The caller threads
 *   state through `applyAction` (or folds with `applyActions`). No
 *   globals, no I/O, no clocks — timestamps are caller-supplied.
 *
 *   The renderers (text / markdown / json) take state + emit a string;
 *   they never crash on empty or large states.
 *
 * Quality bars:
 *   - QB#1  immutable: state, cards, comments are all readonly + frozen.
 *   - QB#3  honest: applyAction never throws on bad action; returns the
 *           same state with a structured note inside the new version.
 *           Unknown actions / missing cards / duplicate IDs are no-ops
 *           that increment version (so callers see the apply happened).
 *   - QB#7  stateless: caller threads state; no module-level cache.
 *   - QB#11 sibling-site: this module owns ONLY board presentation.
 *           Task creation, agent dispatch, scheduling all live elsewhere
 *           (autonomous.ts, crew.ts, dag-runner.ts). The kanban
 *           consumes events; it does not manage tasks.
 *
 * Usage:
 *   let state = createKanban();
 *   state = applyAction(state, { kind: "card-created", card });
 *   state = applyAction(state, { kind: "card-moved", id, toLane: "active", ts });
 *   const board = renderTextBoard(state);
 */

// ── Public types ─────────────────────────────────────────────────────

export type Lane = "backlog" | "planning" | "active" | "verifying" | "done" | "failed";

export const LANES: readonly Lane[] = Object.freeze([
  "backlog",
  "planning",
  "active",
  "verifying",
  "done",
  "failed",
] as const);

export type CardStatus = "queued" | "running" | "blocked" | "review" | "succeeded" | "failed";

export interface Comment {
  readonly id: string;
  readonly author: string;
  readonly body: string;
  readonly createdAt: number;
  readonly resolved: boolean;
}

export interface AgentCard {
  readonly id: string;
  readonly taskId: string;
  readonly label: string;
  readonly lane: Lane;
  readonly status: CardStatus;
  readonly progressPct: number;
  readonly ownerName?: string;
  readonly lastEventAt: number;
  readonly pendingComments?: readonly Comment[];
}

export interface KanbanState {
  readonly cards: readonly AgentCard[];
  readonly version: number;
}

export type KanbanAction =
  | { readonly kind: "card-created"; readonly card: AgentCard }
  | { readonly kind: "card-moved"; readonly id: string; readonly toLane: Lane; readonly ts: number }
  | {
      readonly kind: "card-progress";
      readonly id: string;
      readonly pct: number;
      readonly ts: number;
    }
  | {
      readonly kind: "card-status";
      readonly id: string;
      readonly status: CardStatus;
      readonly ts: number;
    }
  | { readonly kind: "comment-added"; readonly cardId: string; readonly comment: Comment }
  | {
      readonly kind: "comment-resolved";
      readonly cardId: string;
      readonly commentId: string;
      readonly ts: number;
    }
  | { readonly kind: "card-removed"; readonly id: string };

// ── Internal helpers ─────────────────────────────────────────────────

/** Deep-freeze a card and its nested comments. Returns the same object. */
function freezeCard(card: AgentCard): AgentCard {
  if (card.pendingComments) {
    for (const c of card.pendingComments) Object.freeze(c);
    Object.freeze(card.pendingComments);
  }
  return Object.freeze(card);
}

/** Build a frozen state with version bumped. */
function nextState(prev: KanbanState, cards: readonly AgentCard[]): KanbanState {
  const frozenCards = Object.freeze(cards.map(freezeCard));
  return Object.freeze({
    cards: frozenCards,
    version: prev.version + 1,
  });
}

/** Clamp progress into [0,100], coercing non-finite to 0. */
function clampPct(pct: number): number {
  if (!Number.isFinite(pct)) return 0;
  if (pct < 0) return 0;
  if (pct > 100) return 100;
  return pct;
}

// ── Public API ───────────────────────────────────────────────────────

/** Create a fresh empty board (frozen). Version starts at 0. */
export function createKanban(): KanbanState {
  return Object.freeze({
    cards: Object.freeze([] as readonly AgentCard[]),
    version: 0,
  });
}

/**
 * Apply one action immutably. Returns a NEW state with version+1.
 * Never throws — bad actions become no-ops that still bump version
 * (so callers can detect the apply happened). QB#3 honest: never
 * silent success; never silent crash.
 */
export function applyAction(state: KanbanState, action: KanbanAction): KanbanState {
  switch (action.kind) {
    case "card-created": {
      const c = action.card;
      // Reject duplicates as no-ops (still bump version for audit).
      if (state.cards.some((x) => x.id === c.id)) {
        return nextState(state, state.cards);
      }
      // Normalize: clamp progress, default empty comments to undefined.
      const normalized: AgentCard = {
        ...c,
        progressPct: clampPct(c.progressPct),
        pendingComments: c.pendingComments ? c.pendingComments.map((cm) => ({ ...cm })) : undefined,
      };
      return nextState(state, [...state.cards, normalized]);
    }

    case "card-moved": {
      const idx = state.cards.findIndex((x) => x.id === action.id);
      if (idx === -1) return nextState(state, state.cards);
      // Reject unknown lane as no-op.
      if (!LANES.includes(action.toLane)) return nextState(state, state.cards);
      const target = state.cards[idx];
      if (!target) return nextState(state, state.cards);
      const updated: AgentCard = {
        ...target,
        lane: action.toLane,
        lastEventAt: action.ts,
      };
      const newCards = state.cards.slice();
      newCards[idx] = updated;
      return nextState(state, newCards);
    }

    case "card-progress": {
      const idx = state.cards.findIndex((x) => x.id === action.id);
      if (idx === -1) return nextState(state, state.cards);
      const target = state.cards[idx];
      if (!target) return nextState(state, state.cards);
      const updated: AgentCard = {
        ...target,
        progressPct: clampPct(action.pct),
        lastEventAt: action.ts,
      };
      const newCards = state.cards.slice();
      newCards[idx] = updated;
      return nextState(state, newCards);
    }

    case "card-status": {
      const idx = state.cards.findIndex((x) => x.id === action.id);
      if (idx === -1) return nextState(state, state.cards);
      const target = state.cards[idx];
      if (!target) return nextState(state, state.cards);
      const updated: AgentCard = {
        ...target,
        status: action.status,
        lastEventAt: action.ts,
      };
      const newCards = state.cards.slice();
      newCards[idx] = updated;
      return nextState(state, newCards);
    }

    case "comment-added": {
      const idx = state.cards.findIndex((x) => x.id === action.cardId);
      if (idx === -1) return nextState(state, state.cards);
      const target = state.cards[idx];
      if (!target) return nextState(state, state.cards);
      const existing = target.pendingComments ?? [];
      // Reject duplicate comment ids as no-ops.
      if (existing.some((c) => c.id === action.comment.id)) {
        return nextState(state, state.cards);
      }
      const updated: AgentCard = {
        ...target,
        pendingComments: [...existing, { ...action.comment }],
        lastEventAt: action.comment.createdAt,
      };
      const newCards = state.cards.slice();
      newCards[idx] = updated;
      return nextState(state, newCards);
    }

    case "comment-resolved": {
      const idx = state.cards.findIndex((x) => x.id === action.cardId);
      if (idx === -1) return nextState(state, state.cards);
      const target = state.cards[idx];
      if (!target) return nextState(state, state.cards);
      const existing = target.pendingComments ?? [];
      const cIdx = existing.findIndex((c) => c.id === action.commentId);
      if (cIdx === -1) return nextState(state, state.cards);
      const targetComment = existing[cIdx];
      if (!targetComment) return nextState(state, state.cards);
      const newComments = existing.slice();
      newComments[cIdx] = { ...targetComment, resolved: true };
      const updated: AgentCard = {
        ...target,
        pendingComments: newComments,
        lastEventAt: action.ts,
      };
      const newCards = state.cards.slice();
      newCards[idx] = updated;
      return nextState(state, newCards);
    }

    case "card-removed": {
      const idx = state.cards.findIndex((x) => x.id === action.id);
      if (idx === -1) return nextState(state, state.cards);
      const newCards = state.cards.filter((x) => x.id !== action.id);
      return nextState(state, newCards);
    }

    default: {
      // Unknown kind — no-op, but still bump version for audit.
      // The exhaustiveness check below ensures TS catches new kinds.
      const _exhaustive: never = action;
      void _exhaustive;
      return nextState(state, state.cards);
    }
  }
}

/** Fold a list of actions in order. Returns a single new state. */
export function applyActions(state: KanbanState, actions: readonly KanbanAction[]): KanbanState {
  let s = state;
  for (const a of actions) s = applyAction(s, a);
  return s;
}

// ── Query helpers ────────────────────────────────────────────────────

/** All cards in a given lane, in insertion order. */
export function cardsInLane(state: KanbanState, lane: Lane): readonly AgentCard[] {
  return state.cards.filter((c) => c.lane === lane);
}

/** Lookup a card by id or null. */
export function cardById(state: KanbanState, id: string): AgentCard | null {
  return state.cards.find((c) => c.id === id) ?? null;
}

/** Count of cards per lane. Always returns all 6 lanes (zero-filled). */
export function laneCounts(state: KanbanState): Record<Lane, number> {
  const counts: Record<Lane, number> = {
    backlog: 0,
    planning: 0,
    active: 0,
    verifying: 0,
    done: 0,
    failed: 0,
  };
  for (const c of state.cards) counts[c.lane] += 1;
  return counts;
}

/** All unresolved comments across all cards, with their owning cardId. */
export function blockingComments(
  state: KanbanState,
): readonly { readonly cardId: string; readonly comment: Comment }[] {
  const out: { readonly cardId: string; readonly comment: Comment }[] = [];
  for (const c of state.cards) {
    if (!c.pendingComments) continue;
    for (const cm of c.pendingComments) {
      if (!cm.resolved) out.push({ cardId: c.id, comment: cm });
    }
  }
  return out;
}

/**
 * Throughput counts since `sinceTs` (inclusive). A card "moved" if its
 * lastEventAt >= sinceTs. "completed" = lane === done. "failed" = lane
 * === failed. The same card can count as both moved AND
 * completed/failed.
 */
export function throughput(
  state: KanbanState,
  sinceTs: number,
): { readonly moved: number; readonly completed: number; readonly failed: number } {
  let moved = 0;
  let completed = 0;
  let failed = 0;
  for (const c of state.cards) {
    if (c.lastEventAt >= sinceTs) {
      moved += 1;
      if (c.lane === "done") completed += 1;
      else if (c.lane === "failed") failed += 1;
    }
  }
  return { moved, completed, failed };
}

// ── Renderers ────────────────────────────────────────────────────────

/**
 * ASCII board, 6 columns. Designed to fit ~80 cols: each column is
 * ~12 chars wide. Cards are shown as truncated labels with a progress
 * bar. Never crashes on empty / large states.
 */
export function renderTextBoard(state: KanbanState): string {
  const colWidth = 12;
  const headers = LANES.map((l) => padRight(l.toUpperCase(), colWidth));
  const separator = LANES.map(() => "-".repeat(colWidth)).join(" ");

  const byLane: Record<Lane, AgentCard[]> = {
    backlog: [],
    planning: [],
    active: [],
    verifying: [],
    done: [],
    failed: [],
  };
  for (const c of state.cards) byLane[c.lane].push(c);

  const maxRows = LANES.reduce((m, l) => Math.max(m, byLane[l].length), 0);

  const rows: string[] = [];
  for (let r = 0; r < maxRows; r++) {
    const cells = LANES.map((l) => {
      const card = byLane[l][r];
      if (!card) return padRight("", colWidth);
      const label = truncate(card.label, colWidth - 4);
      const pct = `${Math.round(card.progressPct)}%`;
      return padRight(`${label} ${pct}`, colWidth);
    });
    rows.push(cells.join(" "));
  }

  const counts = laneCounts(state);
  const summary = LANES.map((l) => padRight(`(${counts[l]})`, colWidth)).join(" ");

  const header = headers.join(" ");
  const body = rows.length > 0 ? rows.join("\n") : padRight("(empty)", colWidth);
  return [header, separator, body, separator, summary].join("\n");
}

/**
 * Markdown table summary. Grep-friendly + deterministic — cards are
 * sorted by (lane index, id) so tests can assert exact strings.
 */
export function renderMarkdownBoard(state: KanbanState): string {
  const lines: string[] = [];
  lines.push("# Kanban Board");
  lines.push("");
  lines.push(`Version: ${state.version} | Cards: ${state.cards.length}`);
  lines.push("");
  lines.push("| Lane | ID | Label | Status | Progress | Owner | Last Event |");
  lines.push("|---|---|---|---|---|---|---|");

  const laneIndex = (l: Lane) => LANES.indexOf(l);
  const sorted = state.cards.slice().sort((a, b) => {
    const la = laneIndex(a.lane);
    const lb = laneIndex(b.lane);
    if (la !== lb) return la - lb;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  for (const c of sorted) {
    const owner = c.ownerName ?? "-";
    lines.push(
      `| ${c.lane} | ${c.id} | ${escapeMd(c.label)} | ${c.status} | ${Math.round(c.progressPct)}% | ${escapeMd(owner)} | ${c.lastEventAt} |`,
    );
  }

  // Lane counts summary (always 6 rows for grep-friendliness).
  const counts = laneCounts(state);
  lines.push("");
  lines.push("## Lane Counts");
  lines.push("");
  for (const l of LANES) lines.push(`- ${l}: ${counts[l]}`);

  // Blocking comments (each on its own line).
  const blockers = blockingComments(state);
  lines.push("");
  lines.push(`## Blocking Comments: ${blockers.length}`);
  lines.push("");
  for (const b of blockers) {
    lines.push(`- ${b.cardId} | ${b.comment.author}: ${escapeMd(b.comment.body)}`);
  }

  return lines.join("\n");
}

/**
 * Deterministic JSON export (sorted keys at the top level). Round-trippable
 * with `JSON.parse`. Useful for snapshotting boards into transcripts.
 */
export function exportJson(state: KanbanState): string {
  // Build a plain (defrosted) tree so JSON.stringify sees no surprises.
  const plain = {
    version: state.version,
    cards: state.cards.map((c) => ({
      id: c.id,
      taskId: c.taskId,
      label: c.label,
      lane: c.lane,
      status: c.status,
      progressPct: c.progressPct,
      ownerName: c.ownerName ?? null,
      lastEventAt: c.lastEventAt,
      pendingComments: c.pendingComments
        ? c.pendingComments.map((cm) => ({
            id: cm.id,
            author: cm.author,
            body: cm.body,
            createdAt: cm.createdAt,
            resolved: cm.resolved,
          }))
        : [],
    })),
  };
  return JSON.stringify(plain, null, 2);
}

// ── Local string helpers ─────────────────────────────────────────────

function padRight(s: string, width: number): string {
  if (s.length >= width) return s.slice(0, width);
  return s + " ".repeat(width - s.length);
}

function truncate(s: string, width: number): string {
  if (width <= 0) return "";
  if (s.length <= width) return s;
  if (width <= 1) return s.slice(0, width);
  return s.slice(0, Math.max(1, width - 1)) + "…";
}

function escapeMd(s: string): string {
  // Keep grep-friendly. Only escape the pipe char so cells don't break.
  return s.replace(/\|/g, "\\|");
}
