/**
 * Tests for src/daemon/automations.ts.
 *
 * Coverage strategy:
 *   - parseCronExpression: valid, invalid, all field types
 *   - cronMatchesDate: full match, mismatch, range/step/list
 *   - nextCronMatch: returns a future ms for a future schedule
 *   - globMatches: ** and * wildcards, ? placeholder
 *   - extractGlobBase: strips wildcards
 *   - AutomationEngine: CRUD create/update/delete/get/list
 *   - AutomationEngine: persist + reload from disk
 *   - AutomationEngine: webhook dispatch with filter matching
 *   - AutomationEngine: cost-threshold dispatch
 *   - AutomationEngine: getStatus shape
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  mkdtempSync,
  rmSync,
  existsSync,
  readFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AutomationEngine,
  parseCronExpression,
  cronMatchesDate,
  nextCronMatch,
  globMatches,
  extractGlobBase,
  type AutomationConfig,
} from "../../src/daemon/automations.js";

// AutomationEngine reads from WOTANN_HOME/automations.json. We point
// WOTANN_HOME at a temp dir per test so we don't touch the user's real
// config and so each test starts clean.
let workspaceDir: string;
let oldWotannHome: string | undefined;

beforeEach(() => {
  workspaceDir = mkdtempSync(join(tmpdir(), "wotann-auto-test-"));
  oldWotannHome = process.env["WOTANN_HOME"];
  process.env["WOTANN_HOME"] = workspaceDir;
});

afterEach(() => {
  if (oldWotannHome !== undefined) {
    process.env["WOTANN_HOME"] = oldWotannHome;
  } else {
    delete process.env["WOTANN_HOME"];
  }
  rmSync(workspaceDir, { recursive: true, force: true });
});

// ── Pure helpers ────────────────────────────────────

describe("parseCronExpression", () => {
  it("parses a wildcard schedule", () => {
    const parsed = parseCronExpression("* * * * *");
    expect(parsed.minute.type).toBe("wildcard");
    expect(parsed.hour.type).toBe("wildcard");
  });

  it("parses exact values", () => {
    const parsed = parseCronExpression("5 9 * * *");
    expect(parsed.minute.type).toBe("values");
    expect(parsed.minute.values).toEqual([5]);
    expect(parsed.hour.values).toEqual([9]);
  });

  it("parses comma-separated list", () => {
    const parsed = parseCronExpression("0,15,30,45 * * * *");
    expect(parsed.minute.values).toEqual([0, 15, 30, 45]);
  });

  it("parses ranges", () => {
    const parsed = parseCronExpression("0 9-17 * * *");
    expect(parsed.hour.values).toEqual([9, 10, 11, 12, 13, 14, 15, 16, 17]);
  });

  it("parses steps", () => {
    const parsed = parseCronExpression("*/15 * * * *");
    expect(parsed.minute.values).toEqual([0, 15, 30, 45]);
  });

  it("throws on wrong number of fields", () => {
    expect(() => parseCronExpression("* * * *")).toThrow(/5 fields/);
  });
});

describe("cronMatchesDate", () => {
  it("matches every-minute schedule against any date", () => {
    const parsed = parseCronExpression("* * * * *");
    expect(cronMatchesDate(parsed, new Date(2024, 0, 1, 12, 30, 0))).toBe(true);
  });

  it("matches exact minute", () => {
    const parsed = parseCronExpression("30 12 * * *");
    expect(cronMatchesDate(parsed, new Date(2024, 0, 1, 12, 30, 0))).toBe(true);
    expect(cronMatchesDate(parsed, new Date(2024, 0, 1, 12, 31, 0))).toBe(false);
  });

  it("respects step lists", () => {
    const parsed = parseCronExpression("*/10 * * * *");
    expect(cronMatchesDate(parsed, new Date(2024, 0, 1, 12, 10, 0))).toBe(true);
    expect(cronMatchesDate(parsed, new Date(2024, 0, 1, 12, 11, 0))).toBe(false);
  });
});

describe("nextCronMatch", () => {
  it("returns a future epoch ms for a future schedule", () => {
    const parsed = parseCronExpression("0 0 * * *");
    const after = new Date(2024, 5, 15, 8, 0, 0);
    const next = nextCronMatch(parsed, after);
    expect(next).not.toBeNull();
    expect(next).toBeGreaterThan(after.getTime());
  });
});

describe("globMatches + extractGlobBase", () => {
  it("matches exact path with no wildcards", () => {
    expect(globMatches("src/foo.ts", "src/foo.ts")).toBe(true);
  });

  it("matches * within a single segment", () => {
    expect(globMatches("src/*.ts", "src/foo.ts")).toBe(true);
    expect(globMatches("src/*.ts", "src/foo.js")).toBe(false);
  });

  it("matches ** across segments", () => {
    expect(globMatches("src/**/test.ts", "src/a/b/test.ts")).toBe(true);
  });

  it("matches ? as single char", () => {
    expect(globMatches("foo?.ts", "fooa.ts")).toBe(true);
    expect(globMatches("foo?.ts", "fooabc.ts")).toBe(false);
  });

  it("extractGlobBase strips wildcard segments", () => {
    expect(extractGlobBase("src/**/test.ts")).toBe("src");
    expect(extractGlobBase("src/foo/bar.ts")).toBe("src/foo/bar.ts");
    expect(extractGlobBase("*.ts")).toBe("");
  });
});

// ── AutomationEngine ────────────────────────────────

function makeCronAutomation(): Omit<
  AutomationConfig,
  "id" | "createdAt" | "lastRunAt" | "runCount"
> {
  return {
    name: "test-cron",
    enabled: true,
    trigger: { type: "cron", schedule: "* * * * *" },
    agentConfig: {
      model: "gemma:4b",
      systemPrompt: "do x",
      maxTurns: 5,
      maxCost: 0.01,
    },
    memoryScope: "isolated",
  };
}

describe("AutomationEngine - CRUD", () => {
  it("createAutomation assigns id + createdAt + persists", () => {
    const engine = new AutomationEngine();
    const created = engine.createAutomation(makeCronAutomation());
    expect(created.id).toBeDefined();
    expect(created.createdAt).toBeGreaterThan(0);
    expect(created.runCount).toBe(0);
    expect(created.lastRunAt).toBeNull();

    // File was persisted
    expect(existsSync(join(workspaceDir, "automations.json"))).toBe(true);
  });

  it("listAutomations returns all created", () => {
    const engine = new AutomationEngine();
    engine.createAutomation(makeCronAutomation());
    engine.createAutomation({ ...makeCronAutomation(), name: "second" });
    expect(engine.listAutomations().length).toBe(2);
  });

  it("getAutomation returns the requested one or null", () => {
    const engine = new AutomationEngine();
    const created = engine.createAutomation(makeCronAutomation());
    expect(engine.getAutomation(created.id)?.id).toBe(created.id);
    expect(engine.getAutomation("never-existed")).toBeNull();
  });

  it("updateAutomation preserves id + createdAt", () => {
    const engine = new AutomationEngine();
    const created = engine.createAutomation(makeCronAutomation());
    const updated = engine.updateAutomation(created.id, { enabled: false });
    expect(updated).not.toBeNull();
    expect(updated!.id).toBe(created.id);
    expect(updated!.createdAt).toBe(created.createdAt);
    expect(updated!.enabled).toBe(false);
  });

  it("updateAutomation returns null for unknown id", () => {
    const engine = new AutomationEngine();
    expect(engine.updateAutomation("nope", { enabled: false })).toBeNull();
  });

  it("deleteAutomation removes the entry", () => {
    const engine = new AutomationEngine();
    const created = engine.createAutomation(makeCronAutomation());
    expect(engine.deleteAutomation(created.id)).toBe(true);
    expect(engine.getAutomation(created.id)).toBeNull();
    expect(engine.deleteAutomation(created.id)).toBe(false); // already gone
  });
});

describe("AutomationEngine - persistence", () => {
  it("saveConfig writes to disk; loadConfig reads it back", () => {
    const engine = new AutomationEngine();
    engine.createAutomation(makeCronAutomation());

    const written = readFileSync(join(workspaceDir, "automations.json"), "utf-8");
    expect(written).toContain("test-cron");

    // New engine instance reads the same config back
    const engine2 = new AutomationEngine();
    const loaded = engine2.loadConfig();
    expect(loaded.length).toBe(1);
    expect(loaded[0]!.name).toBe("test-cron");
  });

  it("loadConfig returns empty when file missing", () => {
    const engine = new AutomationEngine();
    expect(engine.loadConfig().length).toBe(0);
  });
});

describe("AutomationEngine - webhook dispatch", () => {
  it("only runs matching webhook automations", async () => {
    const engine = new AutomationEngine();

    let executed = 0;
    engine.onExecute(async () => {
      executed++;
    });

    engine.createAutomation({
      name: "pr-opened",
      enabled: true,
      trigger: { type: "webhook", event: "github_pr_opened" },
      agentConfig: {
        model: "gemma:4b",
        systemPrompt: "x",
        maxTurns: 1,
        maxCost: 0.01,
      },
      memoryScope: "isolated",
    });

    await engine.handleWebhookEvent("github_pr_opened", { repo: "x" });
    expect(executed).toBe(1);

    // A different event type should NOT fire
    await engine.handleWebhookEvent("slack_mention", {});
    expect(executed).toBe(1);
  });

  it("honors webhook filter when provided", async () => {
    const engine = new AutomationEngine();
    let executed = 0;
    engine.onExecute(async () => {
      executed++;
    });

    engine.createAutomation({
      name: "filtered-pr",
      enabled: true,
      trigger: {
        type: "webhook",
        event: "github_pr_opened",
        filter: { repo: "wotann" },
      },
      agentConfig: {
        model: "gemma:4b",
        systemPrompt: "x",
        maxTurns: 1,
        maxCost: 0.01,
      },
      memoryScope: "isolated",
    });

    await engine.handleWebhookEvent("github_pr_opened", { repo: "other" });
    expect(executed).toBe(0);

    await engine.handleWebhookEvent("github_pr_opened", { repo: "wotann" });
    expect(executed).toBe(1);
  });
});

describe("AutomationEngine - cost threshold", () => {
  it("fires only when current cost exceeds threshold", async () => {
    const engine = new AutomationEngine();
    let executed = 0;
    engine.onExecute(async () => {
      executed++;
    });

    engine.createAutomation({
      name: "cost-alert",
      enabled: true,
      trigger: { type: "cost_threshold", maxDailyCost: 5.0 },
      agentConfig: {
        model: "gemma:4b",
        systemPrompt: "x",
        maxTurns: 1,
        maxCost: 0.01,
      },
      memoryScope: "isolated",
    });

    await engine.checkCostThreshold(3.0);
    expect(executed).toBe(0);

    await engine.checkCostThreshold(6.0);
    expect(executed).toBe(1);
  });
});

describe("AutomationEngine - status shape", () => {
  it("returns running + automations + recentExecutions", () => {
    const engine = new AutomationEngine();
    engine.createAutomation(makeCronAutomation());
    const status = engine.getStatus();
    expect(status.automations.length).toBe(1);
    expect(Array.isArray(status.recentExecutions)).toBe(true);
    expect(typeof status.running).toBe("boolean");
  });
});
