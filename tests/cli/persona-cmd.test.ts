import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  getActivePersonaName,
  runPersonaCommand,
} from "../../src/cli/commands/persona.js";

const PERSONA_YAML = `name: focused
description: Focused engineering persona.
priorities:
  - depth over breadth
  - finish the last 10%
communication:
  - short paragraphs
  - cite line numbers
decisionFramework: |
  Hot path → safety → correctness → ergonomics.
avoidPatterns:
  - over-apologizing
`;

const SECOND_PERSONA = `name: friendly
description: Warmer voice.
priorities:
  - encourage progress
communication:
  - one sentence at a time
`;

describe("runPersonaCommand", () => {
  let workspaceDir: string;
  let wotannDir: string;

  beforeEach(() => {
    workspaceDir = mkdtempSync(join(tmpdir(), "wotann-persona-cmd-"));
    wotannDir = join(workspaceDir, ".wotann");
    mkdirSync(join(wotannDir, "personas"), { recursive: true });
    writeFileSync(join(wotannDir, "personas", "focused.yaml"), PERSONA_YAML);
    writeFileSync(join(wotannDir, "personas", "friendly.yaml"), SECOND_PERSONA);
  });

  afterEach(() => {
    rmSync(workspaceDir, { recursive: true, force: true });
  });

  it("list — shows all personas with no active marker", async () => {
    const result = await runPersonaCommand({ action: "list", wotannDir });
    expect(result.success).toBe(true);
    expect(result.lines[0]).toContain("2 personas:");
    expect(result.lines.some((l) => l.includes("focused"))).toBe(true);
    expect(result.lines.some((l) => l.includes("friendly"))).toBe(true);
    expect(result.lines.some((l) => l.includes("(active)"))).toBe(false);
  });

  it("list — empty when no personas configured", async () => {
    const emptyWotann = join(workspaceDir, "empty-wotann");
    mkdirSync(emptyWotann, { recursive: true });
    const result = await runPersonaCommand({ action: "list", wotannDir: emptyWotann });
    expect(result.success).toBe(true);
    expect(result.lines[0]).toBe("No personas configured.");
  });

  it("show — prints persona YAML fields", async () => {
    const result = await runPersonaCommand({ action: "show", name: "focused", wotannDir });
    expect(result.success).toBe(true);
    expect(result.lines).toContain("name: focused");
    expect(result.lines).toContain("description: Focused engineering persona.");
    expect(result.lines.some((l) => l.includes("depth over breadth"))).toBe(true);
  });

  it("show — fails when name missing", async () => {
    const result = await runPersonaCommand({ action: "show", wotannDir });
    expect(result.success).toBe(false);
    expect(result.error).toContain("requires a <name>");
  });

  it("show — fails when persona unknown, hints with known list", async () => {
    const result = await runPersonaCommand({ action: "show", name: "nope", wotannDir });
    expect(result.success).toBe(false);
    expect(result.error).toContain("focused");
    expect(result.error).toContain("friendly");
  });

  it("switch — sets active persona and persists to .wotann/active-persona", async () => {
    const result = await runPersonaCommand({ action: "switch", name: "focused", wotannDir });
    expect(result.success).toBe(true);
    expect(result.lines[0]).toContain("Activated persona: focused");
    expect(readFileSync(join(wotannDir, "active-persona"), "utf-8").trim()).toBe("focused");
    expect(getActivePersonaName(wotannDir)).toBe("focused");
  });

  it("switch — fails for unknown persona without touching active-persona file", async () => {
    const result = await runPersonaCommand({ action: "switch", name: "ghost", wotannDir });
    expect(result.success).toBe(false);
    expect(getActivePersonaName(wotannDir)).toBeNull();
  });

  it("active — reports no active persona when none set", async () => {
    const result = await runPersonaCommand({ action: "active", wotannDir });
    expect(result.success).toBe(true);
    expect(result.lines[0]).toContain("No active persona.");
  });

  it("active — after switch, returns active persona + profile", async () => {
    await runPersonaCommand({ action: "switch", name: "friendly", wotannDir });
    const result = await runPersonaCommand({ action: "active", wotannDir });
    expect(result.success).toBe(true);
    expect(result.lines[0]).toBe("active: friendly");
    expect(result.lines).toContain("name: friendly");
  });

  it("active — error when active persona was deleted from disk", async () => {
    await runPersonaCommand({ action: "switch", name: "focused", wotannDir });
    rmSync(join(wotannDir, "personas", "focused.yaml"));
    const result = await runPersonaCommand({ action: "active", wotannDir });
    expect(result.success).toBe(false);
    expect(result.error).toContain("deleted");
  });

  it("list — marks active persona", async () => {
    await runPersonaCommand({ action: "switch", name: "focused", wotannDir });
    const result = await runPersonaCommand({ action: "list", wotannDir });
    expect(result.lines.some((l) => l.includes("focused (active)"))).toBe(true);
    expect(result.lines.some((l) => l.includes("friendly (active)"))).toBe(false);
  });

  it("init — scaffolds default.yaml under .wotann/personas/", async () => {
    const fresh = join(workspaceDir, "fresh-wotann");
    const result = await runPersonaCommand({ action: "init", wotannDir: fresh });
    expect(result.success).toBe(true);
    expect(result.lines[0]).toContain("Created");
    const yaml = readFileSync(join(fresh, "personas", "default.yaml"), "utf-8");
    expect(yaml).toContain("name: default");
    expect(yaml).toContain("WOTANN");
  });

  it("init — idempotent when default.yaml already exists", async () => {
    const result1 = await runPersonaCommand({ action: "init", wotannDir });
    // first init may "already exists" since beforeEach created two personas
    // but NOT default.yaml — so first init should create.
    expect(result1.success).toBe(true);
    const result2 = await runPersonaCommand({ action: "init", wotannDir });
    expect(result2.success).toBe(true);
    expect(result2.lines[0]).toContain("Already exists");
  });
});
