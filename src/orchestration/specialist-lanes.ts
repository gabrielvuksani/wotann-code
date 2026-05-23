import type { AgentDefinition } from "./agent-registry.js";
import { buildNamedIdentityAgents } from "./agent-identity-catalog.js";

export type SpecialistLaneKind = "plan" | "build" | "debug" | "review" | "research" | "verify";

export interface SpecialistLaneRequest {
  readonly id: string;
  readonly prompt: string;
  readonly kind: SpecialistLaneKind;
  readonly priority?: number;
}

export interface SpecialistLaneAssignment {
  readonly requestId: string;
  readonly lane: SpecialistLaneKind;
  readonly agent: AgentDefinition;
  readonly prompt: string;
}

export interface SpecialistLanePlan {
  readonly assignments: readonly SpecialistLaneAssignment[];
  readonly queued: readonly SpecialistLaneRequest[];
  readonly maxConcurrent: number;
}

const KIND_KEYWORDS: Readonly<Record<SpecialistLaneKind, readonly string[]>> = {
  plan: ["act as a planner", "planning", "strategy", "criteria"],
  build: ["act as a builder", "implementation", "code", "edit"],
  debug: ["act as a debugger", "diagnostics", "failure", "trace"],
  review: ["act as a reviewer", "risk", "correctness", "security"],
  research: ["act as a researcher", "search", "synthesis"],
  verify: ["act as a verifier", "verification", "tests", "launch readiness"],
};

export function planSpecialistLanes(input: {
  readonly requests: readonly SpecialistLaneRequest[];
  readonly maxConcurrent: number;
  readonly agents?: readonly AgentDefinition[];
}): SpecialistLanePlan {
  if (!Number.isInteger(input.maxConcurrent) || input.maxConcurrent < 1) {
    throw new Error("maxConcurrent must be a positive integer");
  }
  const agents = input.agents ?? buildNamedIdentityAgents();
  const sorted = [...input.requests].sort(
    (a, b) => (b.priority ?? 0) - (a.priority ?? 0) || a.id.localeCompare(b.id),
  );
  const assignments: SpecialistLaneAssignment[] = [];
  const usedAgents = new Set<string>();

  for (const request of sorted.slice(0, input.maxConcurrent)) {
    const agent = selectAgentForLane(request.kind, agents, usedAgents);
    if (!agent) break;
    usedAgents.add(agent.id);
    assignments.push({
      requestId: request.id,
      lane: request.kind,
      agent,
      prompt: request.prompt,
    });
  }

  const assignedIds = new Set(assignments.map((assignment) => assignment.requestId));
  return {
    assignments,
    queued: sorted.filter((request) => !assignedIds.has(request.id)),
    maxConcurrent: input.maxConcurrent,
  };
}

function selectAgentForLane(
  kind: SpecialistLaneKind,
  agents: readonly AgentDefinition[],
  usedAgents: ReadonlySet<string>,
): AgentDefinition | null {
  const keywords = KIND_KEYWORDS[kind];
  return (
    agents.find(
      (agent) =>
        !usedAgents.has(agent.id) &&
        keywords.some((keyword) => agent.systemPrompt.toLowerCase().includes(keyword)),
    ) ?? null
  );
}
