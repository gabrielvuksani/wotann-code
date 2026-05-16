/**
 * Transcript — borderless scroll container for the v2 message log.
 *
 * Replaces the legacy `ChatView` outer Card wrapping with a flat
 * Box stream. Each message renders as a `TranscriptRow` (or a
 * `ToolCallRow` when the role is `tool` and the message carries
 * `toolName`). No outer frame — the composer below is the only
 * bordered surface on screen.
 *
 * This component is intentionally thin. It does NOT own scroll
 * state, virtualization, or wrap-aware truncation. Those concerns
 * stay in the parent shell (`AppV2`) so this stays trivially
 * snapshot-testable.
 */

import React from "react";
import { Box } from "ink";
import { TranscriptRow, type TranscriptRole } from "./TranscriptRow.js";
import { ToolCallRow, type ToolCallState } from "./ToolCallRow.js";

export interface TranscriptMessage {
  /** Stable id for React keys (callers should use message UUID / index). */
  readonly id: string;
  readonly role: TranscriptRole;
  readonly content: string;
  /** Optional epoch-ms timestamp; surfaces on the row header. */
  readonly timestamp?: number;
  /**
   * Tool-call enrichment — when set, the row renders as a `ToolCallRow`
   * instead of a `TranscriptRow`. Keeps the discriminator on the
   * message shape rather than forcing the parent to fork the render.
   */
  readonly toolCall?: {
    readonly name: string;
    readonly arg?: string;
    readonly meta?: string;
    readonly state?: ToolCallState;
  };
}

export interface TranscriptProps {
  readonly messages: readonly TranscriptMessage[];
}

export function Transcript({ messages }: TranscriptProps): React.ReactElement {
  return (
    <Box flexDirection="column" paddingX={1}>
      {messages.map((msg) => {
        if (msg.toolCall !== undefined) {
          return (
            <ToolCallRow
              key={msg.id}
              name={msg.toolCall.name}
              arg={msg.toolCall.arg}
              meta={msg.toolCall.meta}
              state={msg.toolCall.state}
            />
          );
        }
        return (
          <TranscriptRow
            key={msg.id}
            role={msg.role}
            content={msg.content}
            timestamp={msg.timestamp}
          />
        );
      })}
    </Box>
  );
}
