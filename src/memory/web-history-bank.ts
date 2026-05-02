/**
 * Web-history memory bank — Atlas-style per-domain browsing memory.
 *
 * Stores `WebHistoryEntry` records keyed by `(domain, url)`, persisted via
 * `atomicWriteJson`. Each domain must be explicitly opted in via
 * `setDomainOptIn(domain, true)` BEFORE any entry from that domain is
 * accepted. Entries from non-opted-in domains are rejected with a
 * structured `{ok:false, reason:"domain-not-opted-in"}` envelope — never
 * silently dropped, never stored without consent.
 *
 * Quality bars:
 *   QB #6 — `add` returns structured failure envelopes, never throws on
 *           opt-in violations.
 *   QB #7 — `createWebHistoryBank` returns a fresh closure per call;
 *           NO module-level mutable state.
 *   QB #13 — clock + IO are injected so tests can run with deterministic
 *           timestamps and an in-memory persister (no process.env reads).
 *
 * `searchByQuery` returns entries ranked by simple keyword overlap on
 * `title` + `content`, broken by recency. Pure ranking — no embedding
 * dependencies, no network. The bank is honest about scope: it's a
 * lightweight browsing-memory layer, not an embedding vector store.
 */

// ── Types ──────────────────────────────────────────────────

export interface WebHistoryEntry {
  readonly url: string;
  readonly domain: string;
  readonly title: string;
  readonly content: string;
  readonly ts: number;
  readonly domainOptIn: boolean;
}

export interface AddResult {
  readonly ok: boolean;
  readonly reason?: "domain-not-opted-in" | "invalid-url";
  readonly entry?: WebHistoryEntry;
}

export interface SearchOptions {
  readonly limit?: number;
  readonly domain?: string;
  readonly minScore?: number;
}

export interface RankedEntry {
  readonly entry: WebHistoryEntry;
  readonly score: number;
}

export interface WebHistoryPersister {
  readonly write: (path: string, data: unknown) => Promise<void>;
  readonly read: (path: string) => Promise<unknown>;
}

export interface WebHistoryBankOptions {
  readonly storePath?: string;
  readonly now?: () => number;
  readonly persister?: WebHistoryPersister;
}

export interface WebHistoryBank {
  readonly setDomainOptIn: (domain: string, optedIn: boolean) => void;
  readonly isDomainOptedIn: (domain: string) => boolean;
  readonly add: (
    input: Omit<WebHistoryEntry, "ts" | "domainOptIn"> & { readonly ts?: number },
  ) => AddResult;
  readonly get: (url: string) => WebHistoryEntry | null;
  readonly remove: (url: string) => boolean;
  readonly list: (domain?: string) => readonly WebHistoryEntry[];
  readonly searchByQuery: (query: string, opts?: SearchOptions) => readonly RankedEntry[];
  readonly persist: () => Promise<void>;
  readonly load: () => Promise<void>;
  readonly clear: () => void;
}

// ── Helpers (pure) ─────────────────────────────────────────

function extractDomain(url: string): string | null {
  try {
    const u = new URL(url);
    return u.hostname.toLowerCase();
  } catch {
    return null;
  }
}

function tokenize(text: string): readonly string[] {
  return text
    .toLowerCase()
    .split(/\W+/)
    .filter((w) => w.length >= 2);
}

/**
 * Ranking: count overlap tokens between query and entry's
 * (title + content), then add a small recency boost. Deterministic and
 * dependency-free — no embeddings, no fuzzy match, no stemming. Honest
 * about being a baseline.
 */
function scoreEntry(query: string, entry: WebHistoryEntry, nowTs: number): number {
  const qTokens = new Set(tokenize(query));
  if (qTokens.size === 0) return 0;
  const entryTokens = tokenize(`${entry.title} ${entry.content}`);
  let overlap = 0;
  for (const t of entryTokens) {
    if (qTokens.has(t)) overlap += 1;
  }
  if (overlap === 0) return 0;
  // Recency boost: 0.0 to 0.5 over 30 days, never dominates overlap.
  const ageMs = Math.max(0, nowTs - entry.ts);
  const ageDays = ageMs / (1000 * 60 * 60 * 24);
  const recency = Math.max(0, 0.5 - ageDays / 60);
  return overlap + recency;
}

function isParsedShape(data: unknown): data is {
  optIns: Record<string, boolean>;
  entries: WebHistoryEntry[];
} {
  if (typeof data !== "object" || data === null) return false;
  const obj = data as { optIns?: unknown; entries?: unknown };
  return typeof obj.optIns === "object" && Array.isArray(obj.entries);
}

// ── Factory ────────────────────────────────────────────────

export function createWebHistoryBank(options: WebHistoryBankOptions = {}): WebHistoryBank {
  const now = options.now ?? Date.now;
  const storePath = options.storePath;
  const persister = options.persister;

  const optIns = new Map<string, boolean>();
  const entries = new Map<string, WebHistoryEntry>();

  function setDomainOptIn(domain: string, optedIn: boolean): void {
    optIns.set(domain.toLowerCase(), optedIn);
  }

  function isDomainOptedIn(domain: string): boolean {
    return optIns.get(domain.toLowerCase()) === true;
  }

  function add(
    input: Omit<WebHistoryEntry, "ts" | "domainOptIn"> & { readonly ts?: number },
  ): AddResult {
    const parsedDomain = extractDomain(input.url);
    if (!parsedDomain) return { ok: false, reason: "invalid-url" };
    const domainKey = (input.domain || parsedDomain).toLowerCase();
    if (!isDomainOptedIn(domainKey)) {
      return { ok: false, reason: "domain-not-opted-in" };
    }
    const entry: WebHistoryEntry = {
      url: input.url,
      domain: domainKey,
      title: input.title,
      content: input.content,
      ts: input.ts ?? now(),
      domainOptIn: true,
    };
    entries.set(input.url, entry);
    return { ok: true, entry };
  }

  function get(url: string): WebHistoryEntry | null {
    return entries.get(url) ?? null;
  }

  function remove(url: string): boolean {
    return entries.delete(url);
  }

  function list(domain?: string): readonly WebHistoryEntry[] {
    const out: WebHistoryEntry[] = [];
    for (const e of entries.values()) {
      if (domain && e.domain !== domain.toLowerCase()) continue;
      out.push(e);
    }
    out.sort((a, b) => b.ts - a.ts);
    return out;
  }

  function searchByQuery(query: string, opts: SearchOptions = {}): readonly RankedEntry[] {
    const limit = opts.limit ?? 20;
    const minScore = opts.minScore ?? 0.5;
    const tNow = now();
    const ranked: RankedEntry[] = [];
    for (const e of entries.values()) {
      if (opts.domain && e.domain !== opts.domain.toLowerCase()) continue;
      const score = scoreEntry(query, e, tNow);
      if (score >= minScore) ranked.push({ entry: e, score });
    }
    ranked.sort((a, b) => b.score - a.score);
    return ranked.slice(0, limit);
  }

  async function persist(): Promise<void> {
    if (!storePath || !persister) return;
    const optInsObj: Record<string, boolean> = {};
    for (const [k, v] of optIns) optInsObj[k] = v;
    await persister.write(storePath, {
      optIns: optInsObj,
      entries: Array.from(entries.values()),
    });
  }

  async function load(): Promise<void> {
    if (!storePath || !persister) return;
    const data = await persister.read(storePath);
    if (!isParsedShape(data)) return;
    for (const [k, v] of Object.entries(data.optIns)) {
      if (typeof v === "boolean") optIns.set(k.toLowerCase(), v);
    }
    for (const e of data.entries) {
      entries.set(e.url, e);
    }
  }

  function clear(): void {
    entries.clear();
    optIns.clear();
  }

  return {
    setDomainOptIn,
    isDomainOptedIn,
    add,
    get,
    remove,
    list,
    searchByQuery,
    persist,
    load,
    clear,
  };
}
