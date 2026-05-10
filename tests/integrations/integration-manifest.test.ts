import { describe, expect, it } from "vitest";
import {
  EXAMPLE_GITHUB_MANIFEST,
  createIntegrationRegistry,
  deriveCliCommands,
  deriveMcpTools,
  renderPath,
  validateActionInput,
  validateManifest,
  type ActionSpec,
  type IntegrationManifest,
  type ParamSpec,
} from "../../src/integrations/integration-manifest.js";

describe("validateManifest — example GitHub manifest", () => {
  it("validates the bundled GitHub example", () => {
    const v = validateManifest(EXAMPLE_GITHUB_MANIFEST);
    expect(v.ok).toBe(true);
  });
});

describe("validateManifest — failure modes", () => {
  it("rejects non-object", () => {
    expect(validateManifest(null).ok).toBe(false);
    expect(validateManifest(42).ok).toBe(false);
  });

  it("rejects bad name", () => {
    const v = validateManifest({ ...EXAMPLE_GITHUB_MANIFEST, name: "BadName!" });
    expect(v.ok).toBe(false);
  });

  it("rejects wrong version", () => {
    const v = validateManifest({ ...EXAMPLE_GITHUB_MANIFEST, version: 2 });
    expect(v.ok).toBe(false);
  });

  it("rejects missing transport", () => {
    const m = { ...EXAMPLE_GITHUB_MANIFEST };
    delete (m as { transport?: unknown }).transport;
    expect(validateManifest(m).ok).toBe(false);
  });

  it("rejects bad http baseUrl", () => {
    const v = validateManifest({
      ...EXAMPLE_GITHUB_MANIFEST,
      transport: { kind: "http", baseUrl: "ftp://nope.com" },
    });
    expect(v.ok).toBe(false);
  });

  it("rejects empty actions array", () => {
    const v = validateManifest({ ...EXAMPLE_GITHUB_MANIFEST, actions: [] });
    expect(v.ok).toBe(false);
  });

  it("rejects duplicate action ids", () => {
    const action = EXAMPLE_GITHUB_MANIFEST.actions[0]!;
    const v = validateManifest({
      ...EXAMPLE_GITHUB_MANIFEST,
      actions: [action, action],
    });
    expect(v.ok).toBe(false);
  });

  it("rejects http action without pathTemplate", () => {
    const v = validateManifest({
      ...EXAMPLE_GITHUB_MANIFEST,
      actions: [
        {
          id: "noop",
          description: "x",
          inputSchema: {},
          method: "GET",
        },
      ],
    });
    expect(v.ok).toBe(false);
  });
});

describe("renderPath", () => {
  it("substitutes single placeholder", () => {
    const r = renderPath("/users/{id}", { id: 42 });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.path).toBe("/users/42");
  });

  it("substitutes multiple placeholders", () => {
    const r = renderPath("/repos/{owner}/{repo}/issues", { owner: "a", repo: "b" });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.path).toBe("/repos/a/b/issues");
  });

  it("URL-encodes substitution values", () => {
    const r = renderPath("/q/{q}", { q: "a b/c" });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.path).toBe("/q/a%20b%2Fc");
  });

  it("returns error for missing placeholder", () => {
    const r = renderPath("/x/{a}", { b: "y" });
    expect(r.ok).toBe(false);
  });

  it("returns error for null placeholder value", () => {
    const r = renderPath("/x/{a}", { a: null });
    expect(r.ok).toBe(false);
  });
});

describe("validateActionInput", () => {
  const action: ActionSpec = {
    id: "test",
    description: "x",
    inputSchema: {
      name: { type: "string", required: true } as ParamSpec,
      count: { type: "number", required: false } as ParamSpec,
      tag: {
        type: "string",
        required: false,
        enum: ["a", "b", "c"],
      } as ParamSpec,
    },
  };

  it("accepts valid input", () => {
    expect(validateActionInput(action, { name: "x", count: 1, tag: "a" }).ok).toBe(true);
  });

  it("rejects missing required", () => {
    expect(validateActionInput(action, { count: 1 }).ok).toBe(false);
  });

  it("rejects wrong type", () => {
    expect(validateActionInput(action, { name: 42 }).ok).toBe(false);
  });

  it("rejects bad enum value", () => {
    expect(validateActionInput(action, { name: "x", tag: "z" }).ok).toBe(false);
  });

  it("accepts when optional missing", () => {
    expect(validateActionInput(action, { name: "x" }).ok).toBe(true);
  });
});

describe("deriveMcpTools", () => {
  it("emits one MCP tool per action with namespaced name", () => {
    const tools = deriveMcpTools(EXAMPLE_GITHUB_MANIFEST);
    expect(tools).toHaveLength(2);
    expect(tools[0]?.name).toBe("github.list_issues");
    expect(tools[1]?.name).toBe("github.create_issue");
  });

  it("includes JSONSchema-shaped properties + required", () => {
    const tools = deriveMcpTools(EXAMPLE_GITHUB_MANIFEST);
    const t = tools[0]!;
    const schema = t.inputSchema as { type: string; properties: Record<string, unknown>; required: string[] };
    expect(schema.type).toBe("object");
    expect(schema.required).toContain("owner");
    expect(schema.required).toContain("repo");
    expect(schema.properties.state).toBeDefined();
  });
});

describe("deriveCliCommands", () => {
  it("emits one CLI verb per action with kebab-case", () => {
    const cmds = deriveCliCommands(EXAMPLE_GITHUB_MANIFEST);
    expect(cmds[0]?.verb).toBe("list-issues");
    expect(cmds[1]?.verb).toBe("create-issue");
  });

  it("includes --flag per input param with required marking", () => {
    const cmds = deriveCliCommands(EXAMPLE_GITHUB_MANIFEST);
    const opts = cmds[0]!.options;
    const ownerOpt = opts.find((o: { flag: string }) => o.flag.includes("owner"));
    expect(ownerOpt?.required).toBe(true);
    const stateOpt = opts.find((o: { flag: string }) => o.flag.includes("state"));
    expect(stateOpt?.required).toBe(false);
  });
});

describe("createIntegrationRegistry", () => {
  it("registers, retrieves, lists", () => {
    const reg = createIntegrationRegistry();
    const r = reg.register(EXAMPLE_GITHUB_MANIFEST);
    expect(r.ok).toBe(true);
    expect(reg.get("github")?.name).toBe("github");
    expect(reg.list()).toHaveLength(1);
  });

  it("rejects invalid manifest", () => {
    const reg = createIntegrationRegistry();
    const r = reg.register({ name: "BAD", version: 2 } as unknown as IntegrationManifest);
    expect(r.ok).toBe(false);
  });

  it("unregisters", () => {
    const reg = createIntegrationRegistry();
    reg.register(EXAMPLE_GITHUB_MANIFEST);
    expect(reg.unregister("github")).toBe(true);
    expect(reg.unregister("github")).toBe(false);
  });

  it("returns null for missing", () => {
    expect(createIntegrationRegistry().get("missing")).toBeNull();
  });

  it("filters by tag", () => {
    const reg = createIntegrationRegistry();
    reg.register(EXAMPLE_GITHUB_MANIFEST);
    expect(reg.byTag("dev")).toHaveLength(1);
    expect(reg.byTag("nonexistent")).toHaveLength(0);
  });

  it("allActions returns flattened action list", () => {
    const reg = createIntegrationRegistry();
    reg.register(EXAMPLE_GITHUB_MANIFEST);
    const actions = reg.allActions();
    expect(actions).toHaveLength(2);
    expect(actions[0]?.integration).toBe("github");
  });

  it("two registries are isolated (no module state)", () => {
    const a = createIntegrationRegistry();
    const b = createIntegrationRegistry();
    a.register(EXAMPLE_GITHUB_MANIFEST);
    expect(b.list()).toHaveLength(0);
  });
});
