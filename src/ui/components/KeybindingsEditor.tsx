/**
 * Keybindings Editor — runtime keymap rebind overlay.
 *
 * Mounted by `/keymap` (see slash-commands/handlers/codex-parity.ts).
 * Shows the active bindings list; user picks one, presses the new chord,
 * and the override is persisted to `~/.wotann/keymap.json` so it
 * survives restarts.
 *
 * ── UX ────────────────────────────────────────────────────────────────────
 *  - Up/Down navigates the binding list.
 *  - Enter starts "capture mode" for the highlighted row — the next
 *    keystroke is recorded as the new binding for that action.
 *  - During capture, Esc cancels (keeps the existing binding).
 *  - Outside capture, Esc closes the editor; `r` resets the highlighted
 *    binding to its default; `w` writes overrides to disk.
 *
 * ── Persist format ────────────────────────────────────────────────────────
 *  JSON object: `{ "<action>": { "key": "<input>", "ctrl"?, "meta"?, "shift"? }, ... }`
 *  Path: `${resolveWotannHomeSubdir("keymap.json")}` — honors WOTANN_HOME.
 *
 * ── Quality bars ──────────────────────────────────────────────────────────
 *  - QB#6 honest fallback: when the persist write fails, the failure is
 *    surfaced via `onError`, never swallowed.
 *  - QB#7 per-mount state: overrides + capture-target live in React state.
 *    The editor accepts a `persistPathOverride` prop so tests don't write
 *    into the real $HOME (mirrors BridgeOptInScreen's idiom).
 *  - QB#13 env guard: the persist path is resolved via
 *    `resolveWotannHomeSubdir` which reads WOTANN_HOME on every call.
 */

import React, { useCallback, useMemo, useState } from "react";
import { Box, Text, useInput } from "ink";
import { useThemeTone } from "../theme/context.js";
import { Card, KeyHintBar } from "./primitives/index.js";
import type { Keybinding } from "../keybindings.js";
import { resolveWotannHomeSubdir } from "../../utils/wotann-home.js";

interface KeybindingsEditorProps {
  /** Current bindings (typically from `KeybindingManager.getBindings()`). */
  readonly bindings: readonly Keybinding[];
  readonly onClose: () => void;
  readonly onError?: (message: string) => void;
  /**
   * Called when the user successfully captures a new chord. Caller wires
   * this to `KeybindingManager.rebind(action, newKey)` so the live
   * runtime picks up the change.
   */
  readonly onRebind?: (action: string, key: Omit<Keybinding, "action" | "description">) => void;
  /** Persist path override — tests pass a tmp path so HOME stays untouched. */
  readonly persistPathOverride?: string;
}

interface CapturedKey {
  readonly key: string;
  readonly ctrl?: boolean;
  readonly meta?: boolean;
  readonly shift?: boolean;
}

const FOOTER_HINTS_LIST = [
  { keys: "↑/↓", description: "nav" },
  { keys: "Enter", description: "rebind" },
  { keys: "r", description: "reset" },
  { keys: "w", description: "write" },
  { keys: "Esc", description: "close" },
];

const FOOTER_HINTS_CAPTURE = [
  { keys: "Any key", description: "capture" },
  { keys: "Esc", description: "cancel" },
];

/** Format a captured chord for human display: "Ctrl+P", "Shift+Tab", "x". */
function formatChord(c: CapturedKey | Omit<Keybinding, "action" | "description">): string {
  const parts: string[] = [];
  if (c.ctrl) parts.push("Ctrl");
  if (c.meta) parts.push("Meta");
  if (c.shift) parts.push("Shift");
  parts.push(c.key);
  return parts.join("+");
}

export function KeybindingsEditor({
  bindings,
  onClose,
  onError,
  onRebind,
  persistPathOverride,
}: KeybindingsEditorProps): React.ReactElement {
  const { tone } = useThemeTone();
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [capturing, setCapturing] = useState(false);
  /** Action → override chord. Local edits before "w" writes them out. */
  const [overrides, setOverrides] = useState<Record<string, CapturedKey>>({});

  const sorted = useMemo(
    () => [...bindings].sort((a, b) => a.action.localeCompare(b.action)),
    [bindings],
  );

  const clampedIdx = Math.min(selectedIdx, Math.max(0, sorted.length - 1));
  const activeBinding = sorted[clampedIdx];

  const persist = useCallback(() => {
    if (Object.keys(overrides).length === 0) {
      onError?.("Nothing to write: no overrides have been captured.");
      return;
    }
    try {
      const path = persistPathOverride ?? resolveWotannHomeSubdir("keymap.json");
      // require here so the module loads cleanly in test envs where
      // node:fs may be partially mocked (matches feature-flag.ts:156).
      const fs = require("node:fs") as typeof import("node:fs");
      const dir = path.replace(/[\\/][^\\/]*$/, "");
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path, JSON.stringify(overrides, null, 2), { encoding: "utf-8" });
    } catch (err) {
      onError?.(`Persist failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, [overrides, onError, persistPathOverride]);

  useInput((input, key) => {
    if (capturing) {
      if (key.escape) {
        setCapturing(false);
        return;
      }
      if (activeBinding === undefined) {
        setCapturing(false);
        return;
      }
      // Build a captured chord from the raw event. Filter out
      // empty/zero-width inputs (some terminals send those on focus).
      const chord: CapturedKey = {
        key: key.return
          ? "return"
          : key.tab
            ? "tab"
            : key.upArrow
              ? "up"
              : key.downArrow
                ? "down"
                : key.leftArrow
                  ? "left"
                  : key.rightArrow
                    ? "right"
                    : input || "",
        ctrl: key.ctrl ? true : undefined,
        meta: key.meta ? true : undefined,
        shift: key.shift ? true : undefined,
      };
      if (chord.key.length === 0) return;
      setOverrides((prev) => ({ ...prev, [activeBinding.action]: chord }));
      onRebind?.(activeBinding.action, chord);
      setCapturing(false);
      return;
    }

    if (key.escape) {
      onClose();
      return;
    }
    if (key.upArrow) {
      setSelectedIdx((p) => Math.max(0, p - 1));
      return;
    }
    if (key.downArrow) {
      setSelectedIdx((p) => Math.min(sorted.length - 1, p + 1));
      return;
    }
    if (key.return) {
      setCapturing(true);
      return;
    }
    if (input === "r" && activeBinding) {
      setOverrides((prev) => {
        const next = { ...prev };
        delete next[activeBinding.action];
        return next;
      });
      return;
    }
    if (input === "w") {
      persist();
      return;
    }
  });

  return (
    <Card
      tone={tone}
      title={capturing ? "Capture new chord" : "Keybindings"}
      meta={`${sorted.length} bindings · ${Object.keys(overrides).length} override${Object.keys(overrides).length === 1 ? "" : "s"}`}
      accent="primary"
    >
      {capturing && activeBinding ? (
        <Box flexDirection="column" gap={1}>
          <Text color={tone.text}>
            Press the new chord for{" "}
            <Text color={tone.primary} bold>
              {activeBinding.action}
            </Text>
            .
          </Text>
          <Text color={tone.muted}>
            Current: <Text color={tone.text}>{formatChord(activeBinding)}</Text>
          </Text>
        </Box>
      ) : (
        <Box flexDirection="column">
          {sorted.length === 0 ? (
            <Text color={tone.muted}>No keybindings registered.</Text>
          ) : (
            sorted.map((b, idx) => {
              const isSelected = idx === clampedIdx;
              const override = overrides[b.action];
              const currentDisplay = override
                ? `${formatChord(b)} → ${formatChord(override)}`
                : formatChord(b);
              return (
                <Box key={`kb-${b.action}`} gap={1}>
                  <Text color={isSelected ? tone.primary : tone.border}>
                    {isSelected ? "▶" : " "}
                  </Text>
                  <Text color={isSelected ? tone.text : tone.text} bold={isSelected}>
                    {b.action.padEnd(20)}
                  </Text>
                  <Text color={override ? tone.warning : tone.muted}>{currentDisplay}</Text>
                  <Box flexGrow={1} />
                  <Text color={tone.muted} dimColor>
                    {b.description}
                  </Text>
                </Box>
              );
            })
          )}
        </Box>
      )}

      <Box marginTop={1}>
        <KeyHintBar bindings={capturing ? FOOTER_HINTS_CAPTURE : FOOTER_HINTS_LIST} tone={tone} />
      </Box>
    </Card>
  );
}
