/**
 * Prompt input: text input with history, slash command hints,
 * Ctrl+C abort, and visual feedback during streaming.
 *
 * V9 design polish:
 *   - Border + cursor colors come from the design tokens so theme
 *     switches stay coherent with the rest of the surface.
 *   - Slash autocomplete hint moved into a tiny KeyHint-style row that
 *     reads "Tab → /command — description" instead of the cramped
 *     literal joiner.
 *   - Streaming feedback uses the Spinner primitive plus a runic
 *     "ᚠ" mark — the same glyph the StartupScreen + ContextHUD use,
 *     reinforcing the cyan signature.
 *   - Mode badge upgraded to use the Pill primitive when active so
 *     the mode prompt visually agrees with the StatusBar's mode pill.
 */

import React, { useState, useCallback, useEffect, useMemo, useRef } from "react";
import { Box, Text, useInput } from "ink";
import { glyph } from "../theme/tokens.js";
import type { Tone } from "../theme/tokens.js";
import { useThemeTone } from "../theme/context.js";
import { Pill, Spinner } from "./primitives/index.js";
import { ComposerHistory } from "../../tui/composer-history.js";
import { buildSlashPromptSuggestions } from "../../affordances/registry.js";

/**
 * Persistent composer history singleton (module-level). Stored at
 * ~/.wotann/composer-history.txt — Up/Down arrows can recall prompts
 * from previous sessions, not just the current React mount.
 *
 * The in-memory `history` prop array stays as the current-session
 * scratchpad; this singleton is the cross-session persistence layer.
 * Construction is wrapped in try/catch so any I/O hiccup (read-only
 * homedir, etc.) is non-fatal — the composer still works in-memory.
 */
let persistentComposerHistory: ComposerHistory | null = null;
function getPersistentHistory(): ComposerHistory | null {
  if (persistentComposerHistory !== null) return persistentComposerHistory;
  try {
    persistentComposerHistory = new ComposerHistory();
  } catch {
    persistentComposerHistory = null;
  }
  return persistentComposerHistory;
}

/**
 * Streaming-state phrase rotation — same idea as ChatView's
 * THINKING_PHRASES. Visual life on the bottom status row so the
 * streaming indicator doesn't read static when output is slow.
 */
const STREAMING_VERBS = ["Streaming", "Receiving", "Generating", "Composing", "Writing"] as const;

function useStreamingVerb(active: boolean): string {
  const [i, setI] = useState(0);
  useEffect(() => {
    if (!active) {
      setI(0);
      return undefined;
    }
    const id = setInterval(() => setI((n) => (n + 1) % STREAMING_VERBS.length), 2400);
    return () => clearInterval(id);
  }, [active]);
  return STREAMING_VERBS[i] ?? "Streaming";
}

/**
 * Slash popup row cap — Codex CLI uses similar bound. Keeping the
 * popup tight prevents it from eating half the terminal when a
 * generic prefix like `/` shows everything.
 */
const MAX_SLASH_ROWS = 8;

interface PromptInputProps {
  readonly onSubmit: (value: string) => void;
  readonly onChange?: (value: string) => void;
  readonly onAbort?: () => void;
  readonly onPasteImageText?: (value: string) => { readonly handled: boolean; readonly insertText?: string };
  readonly imageAttachmentCount?: number;
  readonly disabled?: boolean;
  readonly isStreaming?: boolean;
  readonly placeholder?: string;
  readonly history?: readonly string[];
  readonly mode?: string;
  readonly value?: string;
  readonly vimMode?: boolean;
}

const SLASH_COMMANDS = buildSlashPromptSuggestions();

export function PromptInput({
  onSubmit,
  onChange,
  onAbort,
  onPasteImageText,
  imageAttachmentCount = 0,
  disabled = false,
  isStreaming = false,
  placeholder = "Ask anything",
  history = [],
  mode = "default",
  value: controlledValue,
  vimMode = false,
}: PromptInputProps): React.ReactElement {
  const { tone } = useThemeTone();
  const [internalValue, setInternalValue] = useState("");
  const [cursorIndex, setCursorIndex] = useState(0);
  const [vimInputMode, setVimInputMode] = useState<"insert" | "normal">("insert");
  const [historyIndex, setHistoryIndex] = useState(-1);
  // Persistent history — survives across processes via ~/.wotann/composer-history.txt.
  // The in-memory `history` prop covers the current session; this covers prior ones.
  // Stable per-mount instance via useRef so navigation cursor state survives
  // re-renders. The shared module-level singleton owns the on-disk file.
  const persistentHistoryRef = useRef<ComposerHistory | null>(null);
  if (persistentHistoryRef.current === null) {
    persistentHistoryRef.current = getPersistentHistory();
  }
  const persistentHistory = persistentHistoryRef.current;
  // Snapshot of persistent entries — used as a fallback when in-memory
  // `history` is exhausted. Memoised so we don't re-read every render.
  const persistentEntries = useMemo(() => {
    try {
      return persistentHistory?.getAll() ?? [];
    } catch {
      return [] as readonly string[];
    }
  }, [persistentHistory]);
  // Slash popup cursor — index into the filtered match list. Reset
  // to 0 whenever the value changes so freshly-typed characters
  // start from the top match.
  const [slashIndex, setSlashIndex] = useState(0);
  // Esc-Esc edit-prev (Codex pattern): track the time of the last
  // standalone Escape press so a quick double-tap (within 500ms) on
  // an empty input recalls the most recent prompt for editing.
  // Single Esc still clears the input as before.
  const [lastEscapeAt, setLastEscapeAt] = useState(0);
  const value = controlledValue ?? internalValue;
  const setValue = useCallback(
    (next: string | ((prev: string) => string)) => {
      const resolved =
        typeof next === "function" ? (next as (prev: string) => string)(value) : next;
      if (controlledValue === undefined) {
        setInternalValue(resolved);
      }
      setCursorIndex((prev) => Math.min(resolved.length, Math.max(0, prev)));
      // Any input change resets the popup cursor to the top match so
      // typing further never leaves the highlight stranded on a row
      // that's been filtered out.
      setSlashIndex(0);
      onChange?.(resolved);
    },
    [controlledValue, onChange, value],
  );

  // Slash popup matches — Codex-style multi-row picker. Upgrade from
  // the prior "show one hint" pattern: now we surface up to 8 matches
  // ordered by exact > prefix > substring, with arrow-key navigation
  // and Tab autocompletes the highlighted entry.
  const slashMatches = (() => {
    if (!value.startsWith("/")) return [] as readonly { cmd: string; desc: string }[];
    const query = value.toLowerCase();
    if (query === "/") {
      // Bare "/" shows the full menu (most-used commands first)
      return SLASH_COMMANDS.slice(0, MAX_SLASH_ROWS);
    }
    const exact: (typeof SLASH_COMMANDS)[number][] = [];
    const prefix: (typeof SLASH_COMMANDS)[number][] = [];
    const substring: (typeof SLASH_COMMANDS)[number][] = [];
    for (const cmd of SLASH_COMMANDS) {
      if (cmd.cmd === query) exact.push(cmd);
      else if (cmd.cmd.startsWith(query)) prefix.push(cmd);
      else if (cmd.cmd.includes(query.slice(1))) substring.push(cmd);
    }
    return [...exact, ...prefix, ...substring].slice(0, MAX_SLASH_ROWS);
  })();
  const showSlashPopup = slashMatches.length > 0 && value.startsWith("/");
  // Clamp the cursor whenever the match set shrinks
  const clampedSlashIndex = Math.min(slashIndex, Math.max(0, slashMatches.length - 1));
  const slashHint = showSlashPopup ? slashMatches[clampedSlashIndex] : null;

  const handleSubmit = useCallback(() => {
    const trimmed = value.trim();
    if (trimmed.length === 0) return;
    // Persist to cross-session history BEFORE clearing. Slash commands and
    // dupes are filtered inside ComposerHistory.add(); errors are swallowed.
    try {
      persistentHistory?.add(trimmed);
    } catch {
      // Best-effort — history is a UX nicety, not correctness.
    }
    onSubmit(trimmed);
    setValue("");
    setCursorIndex(0);
    setVimInputMode("insert");
    setHistoryIndex(-1);
  }, [value, onSubmit, persistentHistory, setValue]);

  const replaceValueWithCursor = useCallback(
    (next: string, nextCursor: number): void => {
      setValue(next);
      setCursorIndex(Math.max(0, Math.min(next.length, nextCursor)));
    },
    [setValue],
  );

  const insertText = useCallback(
    (text: string): void => {
      const next = value.slice(0, cursorIndex) + text + value.slice(cursorIndex);
      replaceValueWithCursor(next, cursorIndex + text.length);
    },
    [cursorIndex, replaceValueWithCursor, value],
  );

  useEffect(() => {
    setCursorIndex((prev) => Math.min(prev, value.length));
  }, [value.length]);

  useInput((input, key) => {
    // Ctrl+C aborts streaming or exits
    if (key.ctrl && input === "c") {
      if (isStreaming && onAbort) {
        onAbort();
      }
      return;
    }

    if (disabled && !isStreaming) return;

    // Pre-2026-04-29 the input was hard-blocked during streaming
    // (`if (isStreaming) return;`). Removed to enable the open-swe
    // check_message_queue port (commit 0ca2fd3 + follow-up): user can
    // type while the agent streams, and handleSubmit at App.tsx:3509
    // routes the typed message into the per-session pending queue,
    // which the runtime drains before the next model.complete() call.
    // Slash commands and `wotann://` deep links still fire immediately
    // (handled by App.tsx handleSubmit's mid-stream branch).

    if (key.return || /^[\r\n]+$/.test(input)) {
      // Multiline support, two paths:
      //   1. Trailing backslash continuation. Universally portable
      //      because every terminal sends a literal '\' then Enter the
      //      same way. Mirrors bash heredocs / shell line-continuation
      //      muscle memory.
      //   2. Shift+Enter when the kitty/CSI-u keyboard protocol is
      //      active (see src/ui/terminal-keyboard-protocol.ts). On
      //      classic terminals the protocol's not enabled and shift on
      //      Enter is indistinguishable from plain Enter, so this
      //      branch is silently inactive — backslash is the fallback.
      if (value.endsWith("\\")) {
        setValue((prev) => prev.slice(0, -1) + "\n");
        return;
      }
      if (key.shift) {
        setValue((prev) => prev + "\n");
        return;
      }
      handleSubmit();
      return;
    }

    if (key.backspace) {
      if (cursorIndex > 0) {
        replaceValueWithCursor(
          value.slice(0, cursorIndex - 1) + value.slice(cursorIndex),
          cursorIndex - 1,
        );
      }
      return;
    }

    if (key.delete) {
      if (cursorIndex < value.length) {
        replaceValueWithCursor(
          value.slice(0, cursorIndex) + value.slice(cursorIndex + 1),
          cursorIndex,
        );
      }
      return;
    }

    // Tab: autocomplete slash command
    if (key.tab && slashHint) {
      replaceValueWithCursor(slashHint.cmd, slashHint.cmd.length);
      return;
    }

    // Arrow nav routes to the slash popup when it's active so users
    // can pick from the multi-row dropdown without their muscle-memory
    // history-recall behaviour collapsing the popup. When the popup
    // is closed (no leading "/"), arrows resume their history-walk
    // role.
    //
    // History composition: in-memory `history` (current session, newest
    // first) is concatenated with persistent entries from prior sessions
    // (oldest first → reversed to newest first) so Up keeps walking back
    // in time once the session-local list is exhausted. Dedup against
    // adjacent entries keeps a fresh session from doubling its own first
    // prompt.
    const persistentNewestFirst =
      persistentEntries.length > 0 ? [...persistentEntries].reverse() : [];
    const combinedHistory: readonly string[] = (() => {
      if (history.length === 0) return persistentNewestFirst;
      if (persistentNewestFirst.length === 0) return history;
      // Avoid duplicating the most recent session prompt at the seam.
      const lastInMemory = history[history.length - 1];
      const trimmedPersistent =
        persistentNewestFirst[0] === lastInMemory
          ? persistentNewestFirst.slice(1)
          : persistentNewestFirst;
      return [...history, ...trimmedPersistent];
    })();

    if (key.ctrl && input === "r") {
      const query = value.trim().toLowerCase();
      const match = combinedHistory.find(
        (entry) => query.length === 0 || entry.toLowerCase().includes(query),
      );
      if (match !== undefined) {
        replaceValueWithCursor(match, match.length);
      }
      return;
    }

    if (key.upArrow) {
      if (showSlashPopup) {
        setSlashIndex((prev) => Math.max(0, prev - 1));
        return;
      }
      if (combinedHistory.length > 0) {
        const newIndex = Math.min(historyIndex + 1, combinedHistory.length - 1);
        setHistoryIndex(newIndex);
        const recalled = combinedHistory[newIndex] ?? "";
        replaceValueWithCursor(recalled, recalled.length);
        return;
      }
    }

    if (key.downArrow) {
      if (showSlashPopup) {
        setSlashIndex((prev) => Math.min(slashMatches.length - 1, prev + 1));
        return;
      }
      const newIndex = Math.max(historyIndex - 1, -1);
      setHistoryIndex(newIndex);
      const recalled = newIndex >= 0 ? (combinedHistory[newIndex] ?? "") : "";
      replaceValueWithCursor(recalled, recalled.length);
      return;
    }

    if (key.leftArrow) {
      setCursorIndex((prev) => Math.max(0, prev - 1));
      return;
    }

    if (key.rightArrow) {
      setCursorIndex((prev) => Math.min(value.length, prev + 1));
      return;
    }

    if (key.escape) {
      if (vimMode && vimInputMode === "insert") {
        setVimInputMode("normal");
        setCursorIndex((prev) => Math.max(0, Math.min(value.length > 0 ? value.length - 1 : 0, prev)));
        return;
      }
      const now = Date.now();
      // Esc-Esc edit-prev: empty input + double-tap within 500ms
      // recalls the most recent prompt. Mirrors Codex CLI's pattern
      // ("Esc Esc edit prev when empty"); footer hint surfaces it
      // when the input is empty. Falls back to persistent history when
      // the current session has no entries yet (V9 ComposerHistory wire).
      if (value.length === 0 && now - lastEscapeAt < 500 && combinedHistory.length > 0) {
        const last = combinedHistory[0] ?? "";
        if (last.length > 0) {
          replaceValueWithCursor(last, last.length);
          setHistoryIndex(0);
        }
        setLastEscapeAt(0);
        return;
      }
      // Single Esc clears input + resets history cursor
      setValue("");
      setCursorIndex(0);
      setHistoryIndex(-1);
      setLastEscapeAt(now);
      return;
    }

    if (vimMode && vimInputMode === "normal") {
      switch (input) {
        case "i":
          setVimInputMode("insert");
          return;
        case "a":
          setCursorIndex((prev) => Math.min(value.length, prev + 1));
          setVimInputMode("insert");
          return;
        case "A":
          setCursorIndex(value.length);
          setVimInputMode("insert");
          return;
        case "I":
          setCursorIndex(0);
          setVimInputMode("insert");
          return;
        case "h":
          setCursorIndex((prev) => Math.max(0, prev - 1));
          return;
        case "l":
          setCursorIndex((prev) => Math.min(Math.max(value.length - 1, 0), prev + 1));
          return;
        case "0":
          setCursorIndex(0);
          return;
        case "$":
          setCursorIndex(Math.max(0, value.length - 1));
          return;
        case "x":
          if (value.length > 0) {
            replaceValueWithCursor(
              value.slice(0, cursorIndex) + value.slice(cursorIndex + 1),
              Math.min(cursorIndex, Math.max(0, value.length - 2)),
            );
          }
          return;
        case "d":
          replaceValueWithCursor("", 0);
          return;
        default:
          return;
      }
    }

    // Pasted terminal text can include a `data:image/...;base64,...`
    // payload or an image path. Intercept multi-character input before
    // it floods the composer with base64.
    if (input.length > 1 && onPasteImageText !== undefined) {
      const result = onPasteImageText(input);
      if (result.handled) {
        if (result.insertText !== undefined && result.insertText.length > 0) {
          insertText(result.insertText);
        }
        return;
      }
    }

    // Regular character input
    if (input && !key.ctrl && !key.meta) {
      insertText(input);
    }
  });

  // Border tone reflects state — streaming green, slash-command warning,
  // idle = subtle border that recedes until you act (calm, competitor-
  // grade; was loud brand cyan). Pulled from tokens so theme cycling
  // stays coherent.
  const borderTone = isStreaming
    ? tone.success
    : value.startsWith("/")
      ? tone.warning
      : tone.border;

  return (
    <Box flexDirection="column">
      {/*
        Slash popup — Codex/Claude-Code-style multi-row picker.
        Shows up to MAX_SLASH_ROWS matches with the highlighted row
        rendered bold + arrow indicator. Arrow keys navigate within
        the popup (instead of the history walk); Tab autocompletes
        the highlighted row's command into the input.
      */}
      {showSlashPopup && (
        <Box
          flexDirection="column"
          borderStyle="round"
          borderColor={tone.warning}
          paddingX={1}
          marginBottom={0}
        >
          {slashMatches.map((entry, idx) => {
            const isActive = idx === clampedSlashIndex;
            return (
              <Box key={entry.cmd} gap={1}>
                <Text color={isActive ? tone.warning : tone.border}>
                  {isActive ? glyph.arrowRight : " "}
                </Text>
                <Text color={isActive ? tone.warning : tone.muted} bold={isActive}>
                  {entry.cmd}
                </Text>
                <Text color={tone.muted}>{glyph.bullet}</Text>
                <Text color={tone.muted}>{entry.desc}</Text>
              </Box>
            );
          })}
          <Box gap={1} marginTop={0}>
            <Text color={tone.muted} dimColor>
              ↑/↓ navigate · Tab fill · Enter run
            </Text>
          </Box>
        </Box>
      )}

      {/* Input box — during streaming, render BOTH a status row + the
          live input so users can queue a next-turn message via the
          open-swe check_message_queue port. */}
      <Box borderStyle="round" borderColor={borderTone} paddingX={2} flexDirection="column">
        {isStreaming && <StreamingStatusRow tone={tone} />}
        {imageAttachmentCount > 0 && (
          <Text color={tone.success}>
            {imageAttachmentCount} image{imageAttachmentCount === 1 ? "" : "s"} attached · Enter sends
          </Text>
        )}
        <Box>
          {mode === "default" && !vimMode ? (
            <Text color={tone.primary}>{glyph.prompt}</Text>
          ) : (
            <Box gap={1}>
              <Pill
                tone={tone}
                label={vimMode ? (vimInputMode === "normal" ? "NORMAL" : "INSERT") : mode}
                variant={vimMode && vimInputMode === "normal" ? "warn" : "info"}
              />
              <Text color={tone.primary}>{glyph.prompt}</Text>
            </Box>
          )}
          <Text> </Text>
          {value.length > 0 ? (
            <RenderedValue
              value={value}
              cursorIndex={cursorIndex}
              cursor={glyph.cursorBlock}
              color={value.startsWith("/") ? tone.warning : tone.text}
              cursorColor={tone.primary}
              normalMode={vimMode && vimInputMode === "normal"}
            />
          ) : (
            <Text>
              <Text color={tone.muted}>
                {isStreaming ? "Type to queue for next turn..." : placeholder}
              </Text>
              <Text color={tone.primary}>{glyph.cursorBlock}</Text>
            </Text>
          )}
        </Box>
      </Box>
    </Box>
  );
}

function RenderedValue({
  value,
  cursorIndex,
  cursor,
  color,
  cursorColor,
  normalMode,
}: {
  readonly value: string;
  readonly cursorIndex: number;
  readonly cursor: string;
  readonly color: string;
  readonly cursorColor: string;
  readonly normalMode: boolean;
}): React.ReactElement {
  const clamped = Math.max(0, Math.min(value.length, cursorIndex));
  if (normalMode) {
    const before = value.slice(0, clamped);
    const active = value[clamped] ?? " ";
    const after = value.slice(clamped + 1);
    return (
      <Text>
        <Text color={color}>{before}</Text>
        <Text color={cursorColor} inverse>
          {active}
        </Text>
        <Text color={color}>{after}</Text>
      </Text>
    );
  }

  return (
    <Text>
      <Text color={color}>{value.slice(0, clamped)}</Text>
      <Text color={cursorColor}>{cursor}</Text>
      <Text color={color}>{value.slice(clamped)}</Text>
    </Text>
  );
}

/**
 * Streaming-state bottom bar — pulled out so the cycling-verb hook
 * doesn't re-render the whole PromptInput every 2.4s. Only the row
 * itself flips when the verb changes.
 */
function StreamingStatusRow({ tone }: { readonly tone: Tone }): React.ReactElement {
  const verb = useStreamingVerb(true);
  return (
    <Box gap={1}>
      <Spinner tone={tone} accent="success" />
      <Text color={tone.muted}>{verb} —</Text>
      <Text color={tone.warning} bold>
        Ctrl+C
      </Text>
      <Text color={tone.muted}>aborts; typing queues for next turn</Text>
    </Box>
  );
}
