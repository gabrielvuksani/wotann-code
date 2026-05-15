/**
 * Tests for src/daemon/transport/socket-path.ts.
 *
 * Verifies the cross-platform IPC endpoint resolver:
 *   - Windows → \\.\pipe\wotann-<id> named pipe path
 *   - POSIX   → unix domain socket in XDG_RUNTIME_DIR or os.tmpdir()
 *   - daemonId override threads through to the path
 *   - isNamedPipe predicate recognizes both forward and backslash forms
 *
 * Tests pass `platform` explicitly so they are deterministic regardless
 * of which OS the test runner happens to be on.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as os from "node:os";
import * as path from "node:path";
import {
  resolveDaemonSocketPath,
  isNamedPipe,
} from "../../../src/daemon/transport/socket-path.js";

describe("resolveDaemonSocketPath", () => {
  const originalXdg = process.env["XDG_RUNTIME_DIR"];

  beforeEach(() => {
    delete process.env["XDG_RUNTIME_DIR"];
  });

  afterEach(() => {
    if (originalXdg === undefined) {
      delete process.env["XDG_RUNTIME_DIR"];
    } else {
      process.env["XDG_RUNTIME_DIR"] = originalXdg;
    }
  });

  it("resolves to a named pipe on win32", () => {
    const p = resolveDaemonSocketPath({ platform: "win32", daemonId: "default" });
    expect(p).toBe("\\\\.\\pipe\\wotann-default");
    expect(isNamedPipe(p)).toBe(true);
  });

  it("resolves to a unix socket path on linux", () => {
    const p = resolveDaemonSocketPath({
      platform: "linux",
      daemonId: "default",
      runtimeDir: "/tmp",
    });
    expect(p).toBe(path.join("/tmp", "wotann-default.sock"));
    expect(p.endsWith(".sock")).toBe(true);
    expect(isNamedPipe(p)).toBe(false);
  });

  it("resolves to a unix socket path on darwin", () => {
    const p = resolveDaemonSocketPath({
      platform: "darwin",
      daemonId: "default",
      runtimeDir: "/tmp",
    });
    expect(p).toBe(path.join("/tmp", "wotann-default.sock"));
    expect(p.endsWith(".sock")).toBe(true);
    expect(isNamedPipe(p)).toBe(false);
  });

  it("respects a custom daemonId on win32", () => {
    const p = resolveDaemonSocketPath({ platform: "win32", daemonId: "test-42" });
    expect(p).toBe("\\\\.\\pipe\\wotann-test-42");
  });

  it("respects a custom daemonId on POSIX", () => {
    const p = resolveDaemonSocketPath({
      platform: "linux",
      daemonId: "test-42",
      runtimeDir: "/tmp",
    });
    expect(p).toBe(path.join("/tmp", "wotann-test-42.sock"));
  });

  it("uses XDG_RUNTIME_DIR when set on linux", () => {
    process.env["XDG_RUNTIME_DIR"] = "/run/user/1000";
    const p = resolveDaemonSocketPath({ platform: "linux", daemonId: "default" });
    expect(p).toBe(path.join("/run/user/1000", "wotann-default.sock"));
  });

  it("falls back to os.tmpdir() when XDG_RUNTIME_DIR is unset on POSIX", () => {
    delete process.env["XDG_RUNTIME_DIR"];
    const p = resolveDaemonSocketPath({ platform: "linux", daemonId: "default" });
    expect(p).toBe(path.join(os.tmpdir(), "wotann-default.sock"));
  });

  it("prefers explicit runtimeDir over XDG_RUNTIME_DIR", () => {
    process.env["XDG_RUNTIME_DIR"] = "/run/user/1000";
    const p = resolveDaemonSocketPath({
      platform: "linux",
      daemonId: "default",
      runtimeDir: "/custom/runtime",
    });
    expect(p).toBe(path.join("/custom/runtime", "wotann-default.sock"));
  });

  it("ignores XDG_RUNTIME_DIR on win32 (named pipe is platform-fixed)", () => {
    process.env["XDG_RUNTIME_DIR"] = "/run/user/1000";
    const p = resolveDaemonSocketPath({ platform: "win32", daemonId: "default" });
    expect(p).toBe("\\\\.\\pipe\\wotann-default");
    expect(p).not.toContain("/run/user/1000");
  });

  it("defaults daemonId to 'default' when not provided", () => {
    const win = resolveDaemonSocketPath({ platform: "win32" });
    expect(win).toBe("\\\\.\\pipe\\wotann-default");

    const posix = resolveDaemonSocketPath({
      platform: "linux",
      runtimeDir: "/tmp",
    });
    expect(posix).toBe(path.join("/tmp", "wotann-default.sock"));
  });

  it("defaults platform to process.platform when not provided", () => {
    const p = resolveDaemonSocketPath({ daemonId: "default", runtimeDir: "/tmp" });
    if (process.platform === "win32") {
      expect(p).toBe("\\\\.\\pipe\\wotann-default");
    } else {
      expect(p).toBe(path.join("/tmp", "wotann-default.sock"));
    }
  });
});

describe("isNamedPipe", () => {
  it("returns true for canonical Windows named pipe paths", () => {
    expect(isNamedPipe("\\\\.\\pipe\\wotann-default")).toBe(true);
    expect(isNamedPipe("\\\\.\\pipe\\wotann-test-42")).toBe(true);
    expect(isNamedPipe("\\\\.\\pipe\\anything-goes-here")).toBe(true);
  });

  it("returns true for forward-slash named pipe form", () => {
    // Node accepts the forward-slash form too on Windows.
    expect(isNamedPipe("//./pipe/wotann-default")).toBe(true);
  });

  it("returns false for unix domain socket paths", () => {
    expect(isNamedPipe("/tmp/wotann-default.sock")).toBe(false);
    expect(isNamedPipe("/run/user/1000/wotann-default.sock")).toBe(false);
    expect(isNamedPipe("/var/run/wotann.sock")).toBe(false);
  });

  it("returns false for plain strings and other paths", () => {
    expect(isNamedPipe("")).toBe(false);
    expect(isNamedPipe("wotann-default.sock")).toBe(false);
    expect(isNamedPipe("C:\\Users\\foo\\wotann.sock")).toBe(false);
    expect(isNamedPipe("\\\\server\\share\\file")).toBe(false); // UNC share, not a pipe
  });
});
