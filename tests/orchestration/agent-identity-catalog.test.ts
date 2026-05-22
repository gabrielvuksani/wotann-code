import { describe, expect, it } from "vitest";

import {
  agentRegistry,
  type AgentDefinition,
} from "../../src/orchestration/agent-registry.js";
import {
  buildNamedIdentityAgents,
  builtInIdentityCount,
} from "../../src/orchestration/agent-identity-catalog.js";

describe("built-in agent identity catalog", () => {
  it("ships 100+ named identities as spawnable registry entries", () => {
    const identities = buildNamedIdentityAgents();
    const ids = new Set(identities.map((agent) => agent.id));

    expect(builtInIdentityCount()).toBeGreaterThanOrEqual(100);
    expect(identities).toHaveLength(builtInIdentityCount());
    expect(ids.size).toBe(identities.length);
    expect(agentRegistry.get("identity-euclid")).toBeDefined();
    expect(agentRegistry.get("identity-newton")).toBeDefined();
    expect(agentRegistry.get("identity-karpathy")).toBeDefined();
  });

  it("gives every identity real prompts and safe tool policies", () => {
    for (const agent of buildNamedIdentityAgents()) {
      assertCompleteAgent(agent);
      expect(agent.systemPrompt).toContain("avoid stubs/placeholders");
      expect(agent.allowedTools.length).toBeGreaterThan(0);
      expect(agent.deniedTools).not.toContain("ComputerUse");
    }
  });
});

function assertCompleteAgent(agent: AgentDefinition): void {
  expect(agent.id).toMatch(/^identity-[a-z0-9-]+$/);
  expect(agent.name.length).toBeGreaterThan(0);
  expect(["strong", "balanced", "fast", "local"]).toContain(agent.model);
  expect(agent.systemPrompt.length).toBeGreaterThan(120);
  expect(agent.availableSkills.length).toBeGreaterThan(0);
  expect(agent.maxTurns).toBeGreaterThan(0);
  expect(agent.timeout).toBeGreaterThan(0);
}
