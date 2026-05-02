/**
 * Format translator: Anthropic ↔ OpenAI message formats.
 * Handles tool_use ↔ function_call, vision images, thinking blocks, streaming events.
 */

import type { AgentMessage } from "../core/types.js";

// ── Anthropic Format Types ──────────────────────────────────

interface AnthropicMessage {
  readonly role: "user" | "assistant";
  readonly content: string | readonly AnthropicContentBlock[];
}

interface AnthropicContentBlock {
  readonly type: "text" | "tool_use" | "tool_result" | "image" | "thinking";
  readonly text?: string;
  readonly id?: string;
  readonly name?: string;
  readonly input?: Record<string, unknown>;
  readonly tool_use_id?: string;
  readonly content?: string;
  readonly thinking?: string;
  readonly source?: { readonly type: "base64"; readonly media_type: string; readonly data: string };
}

// ── OpenAI Format Types ─────────────────────────────────────

/**
 * Round 63: OpenAI vision content parts. The Chat Completions API accepts
 * a mixed array of text + image_url parts on a single user message —
 * matching the same shape openai-compat-adapter produces in its own
 * encodeOpenAIMedia(). When an Anthropic image block survives the
 * translation here, we emit a real `image_url` part instead of the prior
 * lossy "[Image attached]" placeholder.
 */
type OpenAIContentPart =
  | { readonly type: "text"; readonly text: string }
  | {
      readonly type: "image_url";
      readonly image_url: { readonly url: string; readonly detail?: "auto" | "low" | "high" };
    };

interface OpenAIMessage {
  readonly role: "system" | "user" | "assistant" | "tool";
  /**
   * Content shape:
   *   - `string` — plain text (no media, no thinking metadata)
   *   - `null` — assistant turn that's purely tool_calls (no text)
   *   - `OpenAIContentPart[]` — multipart content (vision-bearing turn,
   *     mix of text + image_url)
   */
  readonly content: string | null | readonly OpenAIContentPart[];
  readonly tool_calls?: readonly OpenAIToolCall[];
  readonly tool_call_id?: string;
  readonly name?: string;
}

interface OpenAIToolCall {
  readonly id: string;
  readonly type: "function";
  readonly function: {
    readonly name: string;
    readonly arguments: string;
  };
}

// ── Translation Functions ───────────────────────────────────

export function anthropicToOpenAI(messages: readonly AnthropicMessage[]): readonly OpenAIMessage[] {
  const result: OpenAIMessage[] = [];

  for (const msg of messages) {
    if (typeof msg.content === "string") {
      result.push({ role: msg.role, content: msg.content });
      continue;
    }

    // Complex content blocks
    const textParts: string[] = [];
    const imageParts: OpenAIContentPart[] = [];
    const toolCalls: OpenAIToolCall[] = [];

    for (const block of msg.content) {
      switch (block.type) {
        case "text":
          if (block.text) textParts.push(block.text);
          break;

        case "thinking":
          // Preserve thinking blocks structurally via metadata rather than lossy text
          if (block.thinking) {
            // Store as a developer/system message that's clearly marked as thinking
            result.push({
              role: "assistant",
              content: "",
              metadata: { thinking: block.thinking, type: "thinking_block" },
            } as OpenAIMessage & { metadata: Record<string, string> });
          }
          break;

        case "tool_use":
          if (block.id && block.name && block.input) {
            toolCalls.push({
              id: block.id,
              type: "function",
              function: {
                name: block.name,
                arguments: JSON.stringify(block.input),
              },
            });
          }
          break;

        case "tool_result":
          // Tool results become separate messages in OpenAI format
          result.push({
            role: "tool",
            content: block.content ?? "",
            tool_call_id: block.tool_use_id,
          });
          break;

        case "image":
          // Round 63 vision M2: emit a real `image_url` content part instead
          // of the prior lossy "[Image attached]" string. Anthropic image
          // blocks ship base64 bytes via `block.source`; OpenAI accepts the
          // same as a `data:<mime>;base64,<payload>` URL.
          if (block.source && block.source.type === "base64") {
            imageParts.push({
              type: "image_url",
              image_url: {
                url: `data:${block.source.media_type};base64,${block.source.data}`,
                detail: "auto",
              },
            });
          } else {
            // Fallback: source missing or non-base64 (e.g. URL-typed
            // block in a future Anthropic SDK version). Keep the
            // breadcrumb so the model still sees something.
            textParts.push("[Image attached — encoding unsupported by translator]");
          }
          break;
      }
    }

    if (textParts.length > 0 || imageParts.length > 0 || toolCalls.length > 0) {
      // Build content: prefer the multipart array when imageParts exist,
      // else plain string when only text, else null when only tool_calls.
      let content: string | null | readonly OpenAIContentPart[];
      if (imageParts.length > 0) {
        const allParts: OpenAIContentPart[] = [
          ...imageParts,
          ...(textParts.length > 0 ? [{ type: "text" as const, text: textParts.join("\n") }] : []),
        ];
        content = allParts;
      } else if (textParts.length > 0) {
        content = textParts.join("\n");
      } else {
        content = null;
      }
      result.push({
        role: msg.role,
        content,
        tool_calls: toolCalls.length > 0 ? toolCalls : undefined,
      });
    }
  }

  return result;
}

/**
 * Coerce OpenAI multipart content into Anthropic content blocks. Used by
 * `openAIToAnthropic` when a message arrives with the new vision-bearing
 * shape. Image-url parts become Anthropic `image` blocks; text parts merge.
 *
 * For data: URLs we extract the base64 payload + MIME and emit a base64
 * source. For remote URLs we emit a text breadcrumb (Anthropic Messages API
 * historically required base64; URL sources arrived later — see the
 * adapter for the current authoritative encoder).
 */
function openAIPartsToAnthropicBlocks(
  parts: readonly OpenAIContentPart[],
): readonly AnthropicContentBlock[] {
  const blocks: AnthropicContentBlock[] = [];
  for (const part of parts) {
    if (part.type === "text") {
      blocks.push({ type: "text", text: part.text });
    } else if (part.type === "image_url") {
      const url = part.image_url.url;
      const dataUrlMatch = url.match(/^data:([^;,]+);base64,(.+)$/);
      if (dataUrlMatch) {
        blocks.push({
          type: "image",
          source: { type: "base64", media_type: dataUrlMatch[1]!, data: dataUrlMatch[2]! },
        });
      } else {
        // Remote URL — surface as text breadcrumb. Adapter-level encoding
        // can fetch + base64 if needed.
        blocks.push({ type: "text", text: `[Remote image attached: ${url}]` });
      }
    }
  }
  return blocks;
}

/** Coerce a possibly-multipart OpenAI content into a flat string for legacy paths. */
function flattenOpenAIContent(content: string | null | readonly OpenAIContentPart[]): string {
  if (typeof content === "string") return content;
  if (content === null) return "";
  // Multipart — concatenate text parts; mention image parts inline.
  const pieces: string[] = [];
  for (const part of content) {
    if (part.type === "text") pieces.push(part.text);
    else if (part.type === "image_url")
      pieces.push(`[image attached: ${part.image_url.url.slice(0, 60)}…]`);
  }
  return pieces.join("\n");
}

export function openAIToAnthropic(messages: readonly OpenAIMessage[]): readonly AnthropicMessage[] {
  const result: AnthropicMessage[] = [];

  for (const msg of messages) {
    // Skip system messages (handled separately as system prompt)
    if (msg.role === "system") continue;

    // Tool responses
    if (msg.role === "tool") {
      result.push({
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: msg.tool_call_id,
            content:
              typeof msg.content === "string" ? msg.content : flattenOpenAIContent(msg.content),
          },
        ],
      });
      continue;
    }

    // Messages with tool calls
    if (msg.tool_calls && msg.tool_calls.length > 0) {
      const blocks: AnthropicContentBlock[] = [];

      if (msg.content !== null && msg.content !== undefined) {
        if (typeof msg.content === "string") {
          if (msg.content.length > 0) blocks.push({ type: "text", text: msg.content });
        } else {
          blocks.push(...openAIPartsToAnthropicBlocks(msg.content));
        }
      }

      for (const call of msg.tool_calls) {
        blocks.push({
          type: "tool_use",
          id: call.id,
          name: call.function.name,
          input: JSON.parse(call.function.arguments) as Record<string, unknown>,
        });
      }

      result.push({ role: "assistant", content: blocks });
      continue;
    }

    // Simple text or multipart messages
    if (msg.role === "user" || msg.role === "assistant") {
      if (msg.content === null || msg.content === undefined) {
        result.push({ role: msg.role, content: "" });
      } else if (typeof msg.content === "string") {
        result.push({ role: msg.role, content: msg.content });
      } else {
        // Round 63: multipart content (vision-bearing turn) round-trips
        // back to Anthropic content blocks.
        result.push({ role: msg.role, content: openAIPartsToAnthropicBlocks(msg.content) });
      }
    }
  }

  return result;
}

// ── Unified Message Conversion ──────────────────────────────

export function toAgentMessages(
  messages: readonly (AnthropicMessage | OpenAIMessage)[],
): readonly AgentMessage[] {
  return messages.map((msg) => ({
    role:
      msg.role === "system"
        ? ("system" as const)
        : msg.role === "tool"
          ? ("tool" as const)
          : (msg.role as "user" | "assistant"),
    content:
      typeof msg.content === "string"
        ? msg.content
        : msg.content === null
          ? ""
          : "[complex content]",
  }));
}

// ── Gemini Format Types (session-10 addition) ──────────────────────
//
// Gemini's `generateContent` / streaming endpoint expects `contents: [...]`
// where each content has `role: "user" | "model"` and `parts: [...]`. A part
// is one of `{ text }`, `{ inlineData: { mimeType, data } }`, `{ functionCall:
// { name, args } }`, or `{ functionResponse: { name, response } }`.
// See https://ai.google.dev/api/rest/v1beta/Content
//
// Prior to session-10 the registry claimed Anthropic↔OpenAI↔Gemini
// translation but the translator file had no Gemini conversion; each call
// site had to hand-roll its own. Now all three pairs round-trip here, so
// adapters can share the same translator surface.

interface GeminiContent {
  readonly role: "user" | "model";
  readonly parts: readonly GeminiPart[];
}

interface GeminiPart {
  readonly text?: string;
  readonly inlineData?: { readonly mimeType: string; readonly data: string };
  readonly functionCall?: { readonly name: string; readonly args: Record<string, unknown> };
  readonly functionResponse?: { readonly name: string; readonly response: Record<string, unknown> };
}

function anthropicRoleToGemini(role: AnthropicMessage["role"]): GeminiContent["role"] {
  return role === "assistant" ? "model" : "user";
}

/**
 * Convert Anthropic messages to Gemini `contents`.
 * - `tool_use` → `functionCall`
 * - `tool_result` → `functionResponse`
 * - `image` → `inlineData`
 * - `text` / `thinking` → `text`
 */
export function anthropicToGemini(messages: readonly AnthropicMessage[]): readonly GeminiContent[] {
  const out: GeminiContent[] = [];
  for (const m of messages) {
    const parts: GeminiPart[] = [];
    if (typeof m.content === "string") {
      if (m.content.length > 0) parts.push({ text: m.content });
    } else {
      for (const block of m.content) {
        if (block.type === "text" && typeof block.text === "string") {
          parts.push({ text: block.text });
        } else if (block.type === "thinking" && typeof block.thinking === "string") {
          // Gemini has no native "thinking" part; flatten to text so it isn't
          // silently dropped. Downstream consumers usually filter these anyway.
          parts.push({ text: `[thinking] ${block.thinking}` });
        } else if (block.type === "tool_use" && block.name) {
          parts.push({
            functionCall: { name: block.name, args: block.input ?? {} },
          });
        } else if (block.type === "tool_result" && block.tool_use_id) {
          parts.push({
            functionResponse: {
              name: block.tool_use_id,
              response: { content: block.content ?? "" },
            },
          });
        } else if (
          block.type === "image" &&
          block.source?.type === "base64" &&
          block.source.media_type &&
          block.source.data
        ) {
          parts.push({
            inlineData: {
              mimeType: block.source.media_type,
              data: block.source.data,
            },
          });
        }
      }
    }
    out.push({ role: anthropicRoleToGemini(m.role), parts });
  }
  return out;
}

/**
 * Convert Gemini `contents` to Anthropic messages.
 * - `functionCall` → `tool_use`
 * - `functionResponse` → `tool_result`
 * - `inlineData` → `image`
 * - `text` → `text`
 */
export function geminiToAnthropic(contents: readonly GeminiContent[]): readonly AnthropicMessage[] {
  return contents.map((c) => {
    const blocks: AnthropicContentBlock[] = [];
    for (const part of c.parts) {
      if (typeof part.text === "string") {
        blocks.push({ type: "text", text: part.text });
      } else if (part.functionCall) {
        blocks.push({
          type: "tool_use",
          id: `gemini-${Math.random().toString(36).slice(2, 10)}`,
          name: part.functionCall.name,
          input: part.functionCall.args,
        });
      } else if (part.functionResponse) {
        blocks.push({
          type: "tool_result",
          tool_use_id: part.functionResponse.name,
          content: JSON.stringify(part.functionResponse.response),
        });
      } else if (part.inlineData) {
        blocks.push({
          type: "image",
          source: {
            type: "base64",
            media_type: part.inlineData.mimeType,
            data: part.inlineData.data,
          },
        });
      }
    }
    return {
      role: c.role === "model" ? "assistant" : "user",
      content: blocks,
    };
  });
}

/**
 * Convert OpenAI messages to Gemini contents by routing through Anthropic.
 * Preserves tool_call / tool_result semantics since Anthropic is the
 * richer intermediate (OpenAI's `tool` role → Anthropic `tool_result` →
 * Gemini `functionResponse`).
 */
export function openAIToGemini(messages: readonly OpenAIMessage[]): readonly GeminiContent[] {
  return anthropicToGemini(openAIToAnthropic(messages));
}

/**
 * Convert Gemini contents to OpenAI messages (round-trip via Anthropic).
 */
export function geminiToOpenAI(contents: readonly GeminiContent[]): readonly OpenAIMessage[] {
  return anthropicToOpenAI(geminiToAnthropic(contents));
}
