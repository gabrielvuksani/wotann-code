import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWorkspaceWatcher } from "../../src/daemon/file-watcher.js";

const FLUSH = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

describe("createWorkspaceWatcher", () => {
  let workspaceDir: string;

  beforeEach(() => {
    workspaceDir = mkdtempSync(join(tmpdir(), "wotann-fw-"));
    mkdirSync(join(workspaceDir, "src"), { recursive: true });
    mkdirSync(join(workspaceDir, ".wotann"), { recursive: true });
    mkdirSync(join(workspaceDir, "node_modules", "lodash"), { recursive: true });
    mkdirSync(join(workspaceDir, ".git"), { recursive: true });
  });

  afterEach(() => {
    rmSync(workspaceDir, { recursive: true, force: true });
  });

  it("starts non-blocking (returns immediately, watchers attach async)", () => {
    const onChange = vi.fn();
    const watcher = createWorkspaceWatcher({
      rootDir: workspaceDir,
      onChange,
      // Force the Linux path so we exercise the multi-attach branch.
      platformOverride: "linux",
    });
    // Pre-microtask flush: zero watchers attached.
    expect(watcher.watcherCount()).toBe(0);
    watcher.close();
  });

  it("attaches watchers on Linux for each allow-listed directory", async () => {
    const onChange = vi.fn();
    const watcher = createWorkspaceWatcher({
      rootDir: workspaceDir,
      onChange,
      platformOverride: "linux",
      linuxAllowList: ["src", ".wotann"],
    });
    await FLUSH(20);
    expect(watcher.watcherCount()).toBe(2);
    watcher.close();
    expect(watcher.isActive()).toBe(false);
  });

  it("attaches a single recursive watcher on macOS", async () => {
    const onChange = vi.fn();
    const watcher = createWorkspaceWatcher({
      rootDir: workspaceDir,
      onChange,
      platformOverride: "darwin",
    });
    await FLUSH(20);
    expect(watcher.watcherCount()).toBe(1);
    watcher.close();
  });

  it("emits debounced change events for file writes", async () => {
    const onChange = vi.fn();
    const watcher = createWorkspaceWatcher({
      rootDir: workspaceDir,
      onChange,
      platformOverride: "linux",
      linuxAllowList: ["src"],
      debounceMs: 50,
    });
    await FLUSH(20);
    writeFileSync(join(workspaceDir, "src", "a.ts"), "x");
    writeFileSync(join(workspaceDir, "src", "a.ts"), "xy");
    writeFileSync(join(workspaceDir, "src", "a.ts"), "xyz");
    await FLUSH(150);
    // Debounce collapses N writes into ≤1 callback.
    expect(onChange.mock.calls.length).toBeGreaterThanOrEqual(1);
    expect(onChange.mock.calls.length).toBeLessThanOrEqual(2);
    watcher.close();
  });

  it("filters node_modules and .git events", async () => {
    const onChange = vi.fn();
    const watcher = createWorkspaceWatcher({
      rootDir: workspaceDir,
      onChange,
      platformOverride: "darwin", // recursive, hits all paths
      debounceMs: 50,
    });
    await FLUSH(30);
    writeFileSync(join(workspaceDir, "node_modules", "lodash", "x.js"), "1");
    writeFileSync(join(workspaceDir, ".git", "HEAD"), "ref");
    await FLUSH(120);
    const ignoredCallsCount = onChange.mock.calls.filter((call) => {
      const ev = call[0] as { relPath: string };
      return ev.relPath.includes("node_modules") || ev.relPath.startsWith(".git");
    }).length;
    expect(ignoredCallsCount).toBe(0);
    watcher.close();
  });

  it("close() is idempotent", () => {
    const watcher = createWorkspaceWatcher({
      rootDir: workspaceDir,
      onChange: vi.fn(),
      platformOverride: "darwin",
    });
    watcher.close();
    watcher.close(); // no throw
    watcher.close(); // no throw
    expect(watcher.isActive()).toBe(false);
  });

  it("swallows handler errors so one bad handler doesn't kill the watcher", async () => {
    const goodCalls: unknown[] = [];
    const onChange = vi
      .fn()
      .mockImplementationOnce(() => {
        throw new Error("handler boom");
      })
      .mockImplementation((event: unknown) => {
        goodCalls.push(event);
      });
    const watcher = createWorkspaceWatcher({
      rootDir: workspaceDir,
      onChange,
      platformOverride: "linux",
      linuxAllowList: ["src"],
      debounceMs: 30,
    });
    await FLUSH(20);
    writeFileSync(join(workspaceDir, "src", "a.ts"), "x");
    await FLUSH(80);
    writeFileSync(join(workspaceDir, "src", "b.ts"), "x");
    await FLUSH(80);
    expect(onChange.mock.calls.length).toBeGreaterThanOrEqual(1);
    expect(watcher.isActive()).toBe(true);
    watcher.close();
  });

  it("does not attach for missing allow-listed directories", async () => {
    const onChange = vi.fn();
    const watcher = createWorkspaceWatcher({
      rootDir: workspaceDir,
      onChange,
      platformOverride: "linux",
      linuxAllowList: ["src", "does-not-exist", "also-missing"],
    });
    await FLUSH(20);
    expect(watcher.watcherCount()).toBe(1);
    watcher.close();
  });

  it("close before async attach drops zero watchers cleanly", async () => {
    const onChange = vi.fn();
    const watcher = createWorkspaceWatcher({
      rootDir: workspaceDir,
      onChange,
      platformOverride: "darwin",
    });
    // close before microtask runs
    watcher.close();
    await FLUSH(20);
    expect(watcher.watcherCount()).toBe(0);
    expect(onChange).not.toHaveBeenCalled();
  });
});
