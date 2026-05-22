import { describe, it, expect } from "vitest";
import {
  SandboxSessionLifecycle,
  hashSandboxConfig,
} from "../../src/sandbox/session-lifecycle.js";
import type {
  ExecutionResult,
  SandboxConfig,
  SandboxProvider,
  ContainerInfo,
} from "../../src/sandbox/docker-backend.js";

const baseConfig: SandboxConfig = {
  tier: "docker",
  image: "node:20-slim",
  memoryMb: 512,
  cpuLimit: 1,
  timeoutMs: 30_000,
  networkPolicy: "none",
  volumes: [
    { hostPath: "/repo", containerPath: "/workspace", readOnly: false },
    { hostPath: "/uploads", containerPath: "/uploads", readOnly: true },
  ],
};

class FakeProvider implements SandboxProvider {
  readonly tier = "docker" as const;
  created = 0;
  destroyed: string[] = [];
  executed: Array<{ containerId: string; command: string; workdir?: string }> = [];

  async isAvailable(): Promise<boolean> {
    return true;
  }

  async createContainer(): Promise<string> {
    this.created += 1;
    return `container-${this.created}`;
  }

  async executeInContainer(
    containerId: string,
    command: string,
    workdir?: string,
  ): Promise<ExecutionResult> {
    this.executed.push({ containerId, command, workdir });
    return { exitCode: 0, stdout: command, stderr: "", durationMs: 1, oomKilled: false };
  }

  async destroyContainer(containerId: string): Promise<void> {
    this.destroyed.push(containerId);
  }

  listContainers(): readonly ContainerInfo[] {
    return [];
  }
}

describe("SandboxSessionLifecycle", () => {
  it("reuses one container for the same session and config hash", async () => {
    const provider = new FakeProvider();
    const lifecycle = new SandboxSessionLifecycle({ provider, now: () => 10 });

    const first = await lifecycle.getOrCreate("s1", baseConfig);
    const second = await lifecycle.getOrCreate("s1", {
      ...baseConfig,
      volumes: [...baseConfig.volumes].reverse(),
    });

    expect(first.session.containerId).toBe("container-1");
    expect(second.session.containerId).toBe("container-1");
    expect(second.recreated).toBe(false);
    expect(provider.created).toBe(1);
    expect(provider.destroyed).toEqual([]);
  });

  it("destroys and recreates when session config changes", async () => {
    const provider = new FakeProvider();
    const lifecycle = new SandboxSessionLifecycle({ provider });

    await lifecycle.getOrCreate("s1", baseConfig);
    const changed = await lifecycle.getOrCreate("s1", { ...baseConfig, networkPolicy: "full" });

    expect(changed.recreated).toBe(true);
    expect(changed.session.containerId).toBe("container-2");
    expect(provider.destroyed).toEqual(["container-1"]);
  });

  it("executes commands inside the session container", async () => {
    const provider = new FakeProvider();
    const lifecycle = new SandboxSessionLifecycle({ provider });

    const result = await lifecycle.execute("s1", baseConfig, "npm test", "/workspace");

    expect(result.result.stdout).toBe("npm test");
    expect(provider.executed).toEqual([
      { containerId: "container-1", command: "npm test", workdir: "/workspace" },
    ]);
  });

  it("destroys all tracked sessions and clears records", async () => {
    const provider = new FakeProvider();
    const lifecycle = new SandboxSessionLifecycle({ provider });
    await lifecycle.getOrCreate("s1", baseConfig);
    await lifecycle.getOrCreate("s2", baseConfig);

    const count = await lifecycle.destroyAll();

    expect(count).toBe(2);
    expect(lifecycle.list()).toEqual([]);
    expect(provider.destroyed).toEqual(["container-1", "container-2"]);
  });
});

describe("hashSandboxConfig", () => {
  it("is stable across volume ordering but changes with permissions", () => {
    const reordered = { ...baseConfig, volumes: [...baseConfig.volumes].reverse() };
    const permissionChanged = {
      ...baseConfig,
      volumes: [{ hostPath: "/repo", containerPath: "/workspace", readOnly: true }],
    };

    expect(hashSandboxConfig(reordered)).toBe(hashSandboxConfig(baseConfig));
    expect(hashSandboxConfig(permissionChanged)).not.toBe(hashSandboxConfig(baseConfig));
  });
});
