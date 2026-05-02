/**
 * TabGroupsPanel — Atlas-style tab-groups view for the Desktop app.
 *
 * Calls daemon RPCs `tabs.list` and `tabs.group` to fetch live browser
 * tabs and group them by topic (declared by the daemon). Honest fallback:
 * if the RPC is missing or errors, the panel renders an empty state with
 * the actual error message — never a fake "demo" group.
 *
 * Distinct from `src/browser/tab-registry.ts` (per-target ownership)
 * and `src/browser/tab-graph.ts` (cross-tab piping). This component
 * presents the user-facing grouping; the underlying primitives stay
 * pure.
 */

import { useCallback, useEffect, useState, type CSSProperties } from "react";
import { invoke } from "@tauri-apps/api/core";

// ── Types (mirror the daemon RPC contract) ─────────────────

export interface AtlasTab {
  readonly tabId: string;
  readonly url: string;
  readonly title: string;
}

export interface AtlasTabGroup {
  readonly groupId: string;
  readonly label: string;
  readonly tabIds: readonly string[];
}

export interface AtlasTabsResponse {
  readonly tabs: readonly AtlasTab[];
  readonly groups: readonly AtlasTabGroup[];
}

// ── Style tokens (match settings/* surfaces) ───────────────

const cardStyle: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 8,
  padding: 12,
  borderRadius: 8,
  border: "1px solid var(--border-default)",
  background: "var(--surface-1)",
};

const groupHeaderStyle: CSSProperties = {
  fontSize: 13,
  fontWeight: 600,
  color: "var(--color-text-primary)",
};

const tabRowStyle: CSSProperties = {
  fontSize: 12,
  color: "var(--color-text-muted)",
  padding: "4px 0",
  display: "flex",
  flexDirection: "column",
  gap: 2,
};

// ── Helpers ────────────────────────────────────────────────

async function fetchTabsAndGroups(): Promise<AtlasTabsResponse> {
  // The Tauri command convention used elsewhere in settings/* is
  // `rpc_call({ method, params })`. We use that here.
  const list = (await invoke<unknown>("rpc_call", {
    method: "tabs.list",
    params: {},
  })) as { tabs?: readonly AtlasTab[]; error?: string } | null;
  if (!list || list.error) {
    throw new Error(list?.error ?? "tabs.list returned empty response");
  }
  const tabs = list.tabs ?? [];
  const grouped = (await invoke<unknown>("rpc_call", {
    method: "tabs.group",
    params: { tabIds: tabs.map((t) => t.tabId) },
  })) as { groups?: readonly AtlasTabGroup[]; error?: string } | null;
  if (!grouped || grouped.error) {
    throw new Error(grouped?.error ?? "tabs.group returned empty response");
  }
  return { tabs, groups: grouped.groups ?? [] };
}

function tabsForGroup(
  group: AtlasTabGroup,
  tabsById: ReadonlyMap<string, AtlasTab>,
): readonly AtlasTab[] {
  const out: AtlasTab[] = [];
  for (const id of group.tabIds) {
    const t = tabsById.get(id);
    if (t) out.push(t);
  }
  return out;
}

// ── Component ──────────────────────────────────────────────

export function TabGroupsPanel(): React.JSX.Element {
  const [response, setResponse] = useState<AtlasTabsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const r = await fetchTabsAndGroups();
      setResponse(r);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setResponse(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const tabsById = new Map<string, AtlasTab>();
  if (response) {
    for (const t of response.tabs) tabsById.set(t.tabId, t);
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <h3 style={{ margin: 0, fontSize: 14, fontWeight: 600 }}>Tab Groups</h3>
        <button
          onClick={() => void refresh()}
          disabled={loading}
          className="btn-secondary"
          style={{ fontSize: 11, padding: "4px 10px", cursor: loading ? "wait" : "pointer" }}
          aria-label="Refresh tab groups"
        >
          {loading ? "Refreshing..." : "Refresh"}
        </button>
      </div>

      {error && (
        <div
          role="alert"
          style={{
            ...cardStyle,
            border: "1px solid rgba(255,69,58,0.3)",
            color: "var(--red)",
            fontSize: 12,
          }}
        >
          {error}
        </div>
      )}

      {!error && response && response.groups.length === 0 && !loading && (
        <div style={{ ...cardStyle, color: "var(--color-text-muted)", fontSize: 12 }}>
          No tab groups yet. Open browser tabs from agent tasks to populate this view.
        </div>
      )}

      {response &&
        response.groups.map((group) => {
          const groupTabs = tabsForGroup(group, tabsById);
          return (
            <div key={group.groupId} style={cardStyle}>
              <div style={groupHeaderStyle}>{group.label}</div>
              <div
                style={{
                  fontSize: 10,
                  color: "var(--color-text-muted)",
                  marginBottom: 4,
                }}
              >
                {groupTabs.length} tab{groupTabs.length === 1 ? "" : "s"}
              </div>
              {groupTabs.map((t) => (
                <div key={t.tabId} style={tabRowStyle}>
                  <span
                    style={{
                      fontWeight: 500,
                      color: "var(--color-text-primary)",
                      whiteSpace: "nowrap",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                    }}
                  >
                    {t.title || t.url}
                  </span>
                  <span
                    style={{
                      fontFamily: "ui-monospace, monospace",
                      fontSize: 10,
                      whiteSpace: "nowrap",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                    }}
                  >
                    {t.url}
                  </span>
                </div>
              ))}
            </div>
          );
        })}
    </div>
  );
}
