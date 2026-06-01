import type { ProviderName, RoutingDecision, TaskDescriptor } from "../core/types.js";
import { PROVIDER_DEFAULTS } from "./model-defaults.js";
import { isForbiddenTrustLayerProvider } from "./fallback-chain.js";

export type SmartRoutingLane = "explicit" | "cheap" | "balanced" | "strong";

export interface SmartRoutingInput {
  readonly availableProviders: ReadonlySet<ProviderName>;
  readonly task?: TaskDescriptor;
  readonly prompt?: string;
  readonly explicitProvider?: ProviderName;
  readonly explicitModel?: string;
  readonly unhealthyProviders?: ReadonlySet<ProviderName>;
  readonly budget?: {
    readonly spentUsd: number;
    readonly limitUsd: number;
  };
}

export interface SmartRoutingResult {
  readonly lane: SmartRoutingLane;
  readonly decision: RoutingDecision;
  readonly reason: string;
}

interface Candidate {
  readonly provider: ProviderName;
  readonly model: string;
  readonly tier: 1 | 2 | 3;
  readonly score: number;
}

export function classifySmartRoutingLane(input: Omit<SmartRoutingInput, "availableProviders">): {
  readonly lane: SmartRoutingLane;
  readonly reason: string;
} {
  if (input.explicitModel || input.explicitProvider) {
    return { lane: "explicit", reason: "explicit provider/model selection" };
  }
  if (input.budget && input.budget.limitUsd > 0 && input.budget.spentUsd / input.budget.limitUsd >= 0.75) {
    return { lane: "cheap", reason: "budget pressure" };
  }
  const task = input.task;
  if (task) {
    if (task.priority === "cost" || task.category === "utility" || task.category === "classify") {
      return { lane: "cheap", reason: `task descriptor category=${task.category} priority=${task.priority}` };
    }
    if (
      task.priority === "quality" ||
      task.category === "plan" ||
      task.category === "review" ||
      task.requiresComputerUse ||
      task.requiresVision ||
      task.estimatedTokens > 64_000
    ) {
      return { lane: "strong", reason: `task descriptor category=${task.category} priority=${task.priority}` };
    }
    return { lane: "balanced", reason: `task descriptor category=${task.category}` };
  }

  const prompt = input.prompt?.trim() ?? "";
  if (/^(format|convert|count|sort|parse|extract|summarize json|make json)\b/i.test(prompt)) {
    return { lane: "cheap", reason: "prompt heuristic utility task" };
  }
  if (/\b(architect|deep review|security audit|threat model|migration plan|root cause)\b/i.test(prompt)) {
    return { lane: "strong", reason: "prompt heuristic quality task" };
  }
  return { lane: "balanced", reason: "default balanced lane" };
}

export function resolveSmartRoute(input: SmartRoutingInput): SmartRoutingResult {
  const laneInfo = classifySmartRoutingLane(input);
  if (laneInfo.lane === "explicit") {
    const provider = input.explicitProvider ?? firstAvailable(input.availableProviders);
    if (isForbiddenTrustLayerProvider(provider)) {
      throw new Error(`smart-routing: provider "${provider}" is disabled in the trust layer`);
    }
    const defaults = PROVIDER_DEFAULTS[provider];
    return {
      lane: "explicit",
      reason: laneInfo.reason,
      decision: {
        tier: 2,
        provider,
        model: input.explicitModel ?? defaults?.defaultModel ?? "auto",
        cost: 0,
      },
    };
  }

  const candidates = buildCandidates(input, laneInfo.lane);
  const best = candidates[0];
  if (!best) {
    throw new Error("smart-routing: no healthy configured providers available");
  }
  return {
    lane: laneInfo.lane,
    reason: laneInfo.reason,
    decision: {
      tier: best.tier,
      provider: best.provider,
      model: best.model,
      cost: 0,
    },
  };
}

function buildCandidates(input: SmartRoutingInput, lane: Exclude<SmartRoutingLane, "explicit">): readonly Candidate[] {
  const unhealthy = input.unhealthyProviders ?? new Set<ProviderName>();
  return [...input.availableProviders]
    .filter((provider) => !unhealthy.has(provider) && !isForbiddenTrustLayerProvider(provider))
    .map((provider, index): Candidate | null => {
      const defaults = PROVIDER_DEFAULTS[provider];
      if (!defaults) return null;
      const model =
        lane === "cheap"
          ? defaults.workerModel
          : lane === "strong"
            ? defaults.oracleModel
            : defaults.defaultModel;
      const tier = lane === "cheap" ? 1 : lane === "strong" ? 3 : 2;
      const costScore = lane === "cheap" && defaults.envKeys.length === 0 ? -4 : 0;
      return {
        provider,
        model,
        tier,
        score: index + costScore,
      };
    })
    .filter((candidate): candidate is Candidate => candidate !== null)
    .sort((a, b) => a.score - b.score);
}

function firstAvailable(providers: ReadonlySet<ProviderName>): ProviderName {
  const first = [...providers].find((provider) => !isForbiddenTrustLayerProvider(provider));
  if (!first) throw new Error("smart-routing: explicit route requested but no provider is configured");
  return first;
}
