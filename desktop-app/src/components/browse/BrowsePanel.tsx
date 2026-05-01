/**
 * BrowsePanel — V9 Tier 10 T10.3 mount wrapper.
 *
 * Round 9 wire: previously every callback was a `setStatusMessage`
 * no-op that lied to the user with "not yet wired to daemon" while
 * the panel was already mounted in AppShell. Honest path: route
 * through existing daemon RPCs:
 *   - onTaskSubmit → task.dispatch (real agent-spawn; existing handler)
 *   - onApprove    → task.approve  (existing handler)
 *   - onDeny       → task.reject   (existing handler)
 *   - onAbort      → task.cancel(latestTaskId)
 *
 * The dedicated `browse.*` family doesn't exist on the daemon — but
 * the task.* family covers the same workflow. Browse-specific UI
 * (DOM tree, screenshot stream) is presentation-only and lives in
 * BrowseTab; the wrapper now owns the real data-layer connection.
 *
 * QB #7 per-mount state: every render is a fresh closure. No module-
 * global state. Tracks the latest task id locally so abort can
 * target the right session.
 */

import { useState, useCallback, type JSX } from "react";
import { BrowseTab } from "./BrowseTab.js";
import { commands } from "../../hooks/useTauriCommand";

export function BrowsePanel(): JSX.Element {
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [latestTaskId, setLatestTaskId] = useState<string | null>(null);

  const onApprove = useCallback(async (id: string) => {
    try {
      await commands.rpcCall("task.approve", { taskId: id });
      setStatusMessage(`Approved task ${id}`);
    } catch (err) {
      setStatusMessage(`Approve failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, []);

  const onDeny = useCallback(async (id: string) => {
    try {
      await commands.rpcCall("task.reject", { taskId: id });
      setStatusMessage(`Denied task ${id}`);
    } catch (err) {
      setStatusMessage(`Deny failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, []);

  const onTaskSubmit = useCallback(async (task: string) => {
    const trimmed = task.trim();
    if (!trimmed) return;
    setStatusMessage(`Dispatching: "${trimmed.slice(0, 80)}…"`);
    try {
      const result = (await commands.rpcCall("task.dispatch", { prompt: trimmed })) as
        | { id?: string; taskId?: string }
        | null;
      const taskId = result?.id ?? result?.taskId ?? null;
      if (taskId) {
        setLatestTaskId(taskId);
        setStatusMessage(`Task dispatched: ${taskId}`);
      } else {
        setStatusMessage("Dispatched but no task id returned by daemon.");
      }
    } catch (err) {
      setStatusMessage(`Dispatch failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, []);

  const onAbort = useCallback(async () => {
    if (!latestTaskId) {
      setStatusMessage("No active task to abort.");
      return;
    }
    try {
      await commands.rpcCall("task.cancel", { taskId: latestTaskId });
      setStatusMessage(`Aborted task ${latestTaskId}`);
      setLatestTaskId(null);
    } catch (err) {
      setStatusMessage(`Abort failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, [latestTaskId]);

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
      {statusMessage !== null && (
        <div
          role="status"
          aria-live="polite"
          style={{
            padding: "8px 14px",
            background: "rgba(255, 200, 80, 0.08)",
            color: "var(--w-text, #e6e6ea)",
            fontSize: 12,
            borderBottom: "1px solid rgba(255, 200, 80, 0.15)",
          }}
        >
          {statusMessage}
        </div>
      )}
      <div style={{ flex: 1, minHeight: 0 }}>
        <BrowseTab
          session={null}
          pendingApprovals={[]}
          onApprove={onApprove}
          onDeny={onDeny}
          onTaskSubmit={onTaskSubmit}
          onAbort={onAbort}
        />
      </div>
    </div>
  );
}
