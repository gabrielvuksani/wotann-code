/**
 * tool-schema-flatten-adapter — opt-in pre-processor that runs every
 * ToolSchema through the small-model flattener before the provider
 * serializer converts it to the wire format.
 *
 * Why this lives separately
 * ─────────────────────────
 * The existing `toAnthropicTools` / `toOpenAITools` in
 * src/providers/tool-serializer.ts preserve schemas verbatim — that's
 * the correct behaviour for big models. Pre-flattening would degrade
 * Opus 4.7's tool use, which DOES benefit from nested structure.
 *
 * Small models (4B-9B) are the opposite case: nested schemas confuse
 * them. ForgeCode's TerminalBench #1 spot traces in part to flattening
 * + consistent field order (+5-15pp on tool-bench per the small-model
 * amplifier research doc).
 *
 * This adapter bridges the two worlds. Pass `tools` + tier; get back
 * either the original list (medium/large/unknown) or a flattened
 * list (tiny/small) suitable for handing to the existing serializers.
 *
 * Quality bars
 *   - QB#1 immutability: returns NEW ToolSchema list; never mutates
 *     the input array or per-tool schemas.
 *   - QB#7 per-call state: pure function, no module-level cache.
 *   - QB#11 sibling-site scan: this is the SOLE pre-serializer hook —
 *     adapters opt in by importing here; no scattered conditional
 *     flatten calls.
 */

import { flattenTool, type FlattenableTool } from "./tool-format-flattener.js";
import { classifyModelSize, type ModelSizeTier } from "./model-size-classifier.js";
import type { ToolSchema } from "./types.js";

/**
 * Reshape a flattened tool back into the ToolSchema shape the
 * provider serializers expect. The flattener emits
 * `{ name, description, parameters: Record<string, FlattenedParameter> }`;
 * we re-wrap as `{ name, description, inputSchema: { type: 'object',
 * properties, required } }` so toAnthropicTools / toOpenAITools see
 * an input they already know how to convert.
 */
function flattenedToToolSchema(t: ToolSchema): ToolSchema {
  const flattened = flattenTool(t as FlattenableTool);
  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  for (const [paramName, fp] of Object.entries(flattened.parameters)) {
    // Build a flat JSON-schema description: type, description, optional
    // enum, optional subkey hint. The schema MUST round-trip through
    // applySchemaDiscipline in the serializer without throwing — only
    // standard JSON-schema fields, no $ref.
    const schema: Record<string, unknown> = {
      type: fp.type === "any" ? "string" : fp.type,
      description: fp.description,
    };
    if (fp.subkeys !== undefined && fp.subkeys.length > 0) {
      schema["description"] =
        `${fp.description}${fp.description ? " — " : ""}subkeys: ${fp.subkeys}`;
    }
    if (fp.enumValues !== undefined && fp.enumValues.length > 0) {
      schema["enum"] = [...fp.enumValues];
    }
    properties[paramName] = schema;
    if (fp.required) required.push(paramName);
  }
  const inputSchema: Record<string, unknown> = {
    type: "object",
    properties,
  };
  if (required.length > 0) {
    inputSchema["required"] = required;
  }
  return {
    name: flattened.name,
    description: flattened.description,
    inputSchema,
  };
}

/**
 * Decide whether the active tier should trigger flattening. Tiny +
 * small benefit; medium + large + unknown should not (the nested
 * structure is information).
 */
export function shouldFlattenForTier(tier: ModelSizeTier): boolean {
  return tier === "tiny" || tier === "small";
}

/**
 * Pre-process the tool list for the active model. When the model is
 * tiny/small, every tool is flattened. Otherwise the input list is
 * returned UNCHANGED (no copy allocation — preserves Pareto on the
 * happy path for big models).
 */
export function maybeFlattenToolsForModel(
  tools: readonly ToolSchema[],
  modelId: string | undefined,
): readonly ToolSchema[] {
  if (tools.length === 0) return tools;
  if (modelId === undefined || modelId.length === 0) return tools;
  const tier = classifyModelSize(modelId).tier;
  if (!shouldFlattenForTier(tier)) return tools;
  return tools.map(flattenedToToolSchema);
}

/**
 * Force flattening regardless of tier. For callers that have other
 * signals (low-context-window model, user-pinned small-model mode)
 * that want the flattened shape unconditionally.
 */
export function flattenToolsUnconditionally(tools: readonly ToolSchema[]): readonly ToolSchema[] {
  if (tools.length === 0) return tools;
  return tools.map(flattenedToToolSchema);
}
