import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { defaultPolicy } from "../../../src/sandbox/sandbox-policy.js";
import { createSlashRouter, type SlashContext } from "../../../src/ui/slash-commands/index.js";
import {
  buildV3CapabilityCommands,
  V3_CAPABILITY_COMMANDS,
  type PetMode,
} from "../../../src/ui/slash-commands/handlers/v3-capabilities.js";

const originalHome = process.env.WOTANN_HOME;

function makeCtx(cwd: string, overrides: Partial<SlashContext> = {}): SlashContext {
  return {
    sysMsg: vi.fn(),
    getWorkingDirectory: () => cwd,
    sessionId: undefined,
    getLastAssistantMessage: () => undefined,
    getLastEditedFile: () => undefined,
    env: {},
    setEnv: vi.fn(),
    setGoal: vi.fn(),
    getGoal: () => undefined,
    renameSession: vi.fn(() => true),
    forkSession: vi.fn(() => undefined),
    invokeReviewer: vi.fn(async () => {}),
    ...overrides,
  };
}

function makeRouter() {
  const router = createSlashRouter();
  for (const command of V3_CAPABILITY_COMMANDS) router.register(command);
  return router;
}

function withTempHome(): string {
  const home = mkdtempSync(join(tmpdir(), "wotann-capabilities-"));
  process.env.WOTANN_HOME = home;
  return home;
}

afterEach(() => {
  if (originalHome === undefined) delete process.env.WOTANN_HOME;
  else process.env.WOTANN_HOME = originalHome;
});

describe("v3 capability slash commands", () => {
  it("persists sandbox read dirs and feeds the default kernel policy", async () => {
    const home = withTempHome();
    const cwd = mkdtempSync(join(tmpdir(), "wotann-workspace-"));
    const readable = join(cwd, "reference");
    mkdirSync(readable);
    const readableRealpath = realpathSync(readable);

    try {
      const router = makeRouter();
      const result = await router.dispatch("/sandbox-add-read-dir", "reference", makeCtx(cwd));

      expect(result?.ok).toBe(true);
      expect(result?.ok && result.message).toContain("Sandbox read allowlist updated");
      const saved = JSON.parse(readFileSync(join(home, "sandbox-policy.json"), "utf-8")) as {
        readDirs: string[];
      };
      expect(saved.readDirs).toContain(readableRealpath);
      expect(defaultPolicy(cwd).allowedReadPaths).toContain(readableRealpath);
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("lists installed plugin bins through the marketplace plugin loader", async () => {
    const home = withTempHome();
    const pluginDir = join(home, "plugins", "demo");
    mkdirSync(pluginDir, { recursive: true });
    const binPath = join(pluginDir, "demo-bin.js");
    writeFileSync(binPath, "#!/usr/bin/env node\nconsole.log('demo')\n", "utf-8");
    chmodSync(binPath, 0o755);
    writeFileSync(
      join(pluginDir, "plugin.json"),
      JSON.stringify({
        bins: [{ name: "run", path: "demo-bin.js", description: "Run demo" }],
      }),
      "utf-8",
    );

    try {
      const router = makeRouter();
      const result = await router.dispatch("/plugins", "", makeCtx(process.cwd()));

      expect(result?.ok).toBe(true);
      expect(result?.ok && result.message).toContain("demo");
      expect(result?.ok && result.message).toContain("demo.run");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("drives persona init/list/switch through the CLI persona manager", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "wotann-personality-"));
    try {
      const router = makeRouter();
      const ctx = makeCtx(workspace);

      const init = await router.dispatch("/personality", "init", ctx);
      expect(init?.ok).toBe(true);
      expect(init?.ok && init.message).toContain("default.yaml");

      const switched = await router.dispatch("/personality", "switch default", ctx);
      expect(switched?.ok).toBe(true);
      expect(switched?.ok && switched.message).toContain("Activated persona: default");

      const active = await router.dispatch("/personality", "", ctx);
      expect(active?.ok).toBe(true);
      expect(active?.ok && active.message).toContain("active: default");
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  it("sets and reads a live TUI session title through slash context accessors", async () => {
    let title = "WOTANN session";
    const router = makeRouter();
    const ctx = makeCtx(process.cwd(), {
      getSessionTitle: () => title,
      setSessionTitle: (next) => {
        title = next;
      },
    });

    const set = await router.dispatch("/title", "TerminalBench run", ctx);
    expect(set?.ok).toBe(true);
    expect(title).toBe("TerminalBench run");

    const read = await router.dispatch("/title", "", ctx);
    expect(read?.ok).toBe(true);
    expect(read?.ok && read.message).toContain("TerminalBench run");
  });

  it("toggles raven pet mode through shell accessors", async () => {
    let petMode: PetMode = "off";
    const router = createSlashRouter();
    for (const command of buildV3CapabilityCommands({
      getPetMode: () => petMode,
      setPetMode: (next) => {
        petMode = next;
      },
    })) {
      router.register(command);
    }

    const enabled = await router.dispatch("/pets", "raven", makeCtx(process.cwd()));
    expect(enabled?.ok).toBe(true);
    expect(petMode).toBe("raven");

    const status = await router.dispatch("/pets", "status", makeCtx(process.cwd()));
    expect(status?.ok).toBe(true);
    expect(status?.ok && status.message).toContain("raven");
  });

  it("lists checkout-backed app surfaces without inventing availability", async () => {
    const router = makeRouter();
    const result = await router.dispatch("/apps", "", makeCtx(process.cwd()));

    expect(result?.ok).toBe(true);
    expect(result?.ok && result.message).toContain("CLI");
    expect(result?.ok && result.message).toContain("TUI");
    expect(result?.ok && result.message).toContain("[ok]");
  });
});
