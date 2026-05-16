import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildShellCommand,
  chmodBestEffort,
  claudeBinary,
  clipboardCopy,
  clipboardCopyFallback,
  getPathDelimiter,
  getPlatformShell,
  getHomeDir,
  getTempDir,
  isBinaryOnPath,
  isMacOS,
  isWindows,
  nodeToolBinary,
  nullDevice,
  PATH_DELIMITER,
  pathExtCandidates,
  resolveBinaryWithExt,
  urlOpener,
  whichBinary,
} from "../../src/utils/platform.js";

describe("getPlatformShell", () => {
  it("returns cmd.exe on Windows", () => {
    const s = getPlatformShell("win32");
    expect(s.cmd).toBe("cmd.exe");
    expect(s.args).toEqual(["/c"]);
  });

  it("returns /bin/sh -c on darwin", () => {
    const s = getPlatformShell("darwin");
    expect(s.cmd).toBe("/bin/sh");
    expect(s.args).toEqual(["-c"]);
  });

  it("returns /bin/sh -c on linux", () => {
    const s = getPlatformShell("linux");
    expect(s.cmd).toBe("/bin/sh");
    expect(s.args).toEqual(["-c"]);
  });

  it("frozen return — readers cannot mutate", () => {
    const s = getPlatformShell("linux");
    expect(Object.isFrozen(s)).toBe(true);
    expect(Object.isFrozen(s.args)).toBe(true);
  });
});

describe("buildShellCommand", () => {
  it("Windows: cmd.exe /c <command>", () => {
    const r = buildShellCommand("echo hi", "win32");
    expect(r.file).toBe("cmd.exe");
    expect(r.argv).toEqual(["/c", "echo hi"]);
  });

  it("POSIX: /bin/sh -c <command>", () => {
    const r = buildShellCommand("ls -la", "linux");
    expect(r.file).toBe("/bin/sh");
    expect(r.argv).toEqual(["-c", "ls -la"]);
  });

  it("preserves the command string verbatim — no shell escape mangling", () => {
    const cmd = `echo "hello && world" | grep h`;
    const r = buildShellCommand(cmd, "linux");
    expect(r.argv[1]).toBe(cmd);
  });
});

describe("whichBinary", () => {
  it("returns 'where' on Windows", () => {
    expect(whichBinary("win32")).toBe("where");
  });
  it("returns 'which' on POSIX", () => {
    expect(whichBinary("darwin")).toBe("which");
    expect(whichBinary("linux")).toBe("which");
  });
});

describe("getPathDelimiter", () => {
  it("returns ';' on Windows", () => {
    expect(getPathDelimiter("win32")).toBe(";");
  });
  it("returns ':' on POSIX", () => {
    expect(getPathDelimiter("darwin")).toBe(":");
    expect(getPathDelimiter("linux")).toBe(":");
  });
});

describe("PATH_DELIMITER constant", () => {
  it("matches the current OS", () => {
    expect(PATH_DELIMITER).toBe(process.platform === "win32" ? ";" : ":");
  });
});

describe("getHomeDir / getTempDir", () => {
  it("home returns a non-empty string on every supported OS", () => {
    expect(getHomeDir().length).toBeGreaterThan(0);
  });
  it("tmp returns a non-empty string on every supported OS", () => {
    expect(getTempDir().length).toBeGreaterThan(0);
  });
});

describe("chmodBestEffort", () => {
  it("returns true when chmod succeeds", () => {
    const fakeFs = { chmodSync: vi.fn() };
    expect(chmodBestEffort(fakeFs, "/some/path", 0o755)).toBe(true);
    expect(fakeFs.chmodSync).toHaveBeenCalledWith("/some/path", 0o755);
  });
  it("returns false when chmod throws (e.g. Windows FAT)", () => {
    const fakeFs = {
      chmodSync: vi.fn(() => {
        throw new Error("EINVAL");
      }),
    };
    expect(chmodBestEffort(fakeFs, "/some/path", 0o755)).toBe(false);
  });
});

describe("isWindows / isMacOS", () => {
  it("isWindows true only for win32", () => {
    expect(isWindows("win32")).toBe(true);
    expect(isWindows("darwin")).toBe(false);
    expect(isWindows("linux")).toBe(false);
  });
  it("isMacOS true only for darwin", () => {
    expect(isMacOS("darwin")).toBe(true);
    expect(isMacOS("linux")).toBe(false);
    expect(isMacOS("win32")).toBe(false);
  });
});

describe("nullDevice", () => {
  it("returns 'NUL' on Windows", () => {
    expect(nullDevice("win32")).toBe("NUL");
  });
  it("returns '/dev/null' on POSIX", () => {
    expect(nullDevice("darwin")).toBe("/dev/null");
    expect(nullDevice("linux")).toBe("/dev/null");
  });
  it("respects current platform when no override", () => {
    const expected = process.platform === "win32" ? "NUL" : "/dev/null";
    expect(nullDevice()).toBe(expected);
  });
});

describe("urlOpener", () => {
  const url = "https://example.com/path?q=1";

  it("Windows uses cmd.exe /c start with empty title — prevents URL-as-title bug", () => {
    const r = urlOpener(url, "win32");
    expect(r.file).toBe("cmd.exe");
    expect(r.argv).toEqual(["/c", "start", "", url]);
  });

  it("macOS uses 'open' with bare url", () => {
    const r = urlOpener(url, "darwin");
    expect(r.file).toBe("open");
    expect(r.argv).toEqual([url]);
  });

  it("Linux/other POSIX uses 'xdg-open'", () => {
    const r = urlOpener(url, "linux");
    expect(r.file).toBe("xdg-open");
    expect(r.argv).toEqual([url]);
  });

  it("frozen return — readers cannot mutate", () => {
    const r = urlOpener(url, "linux");
    expect(Object.isFrozen(r)).toBe(true);
    expect(Object.isFrozen(r.argv)).toBe(true);
  });

  it("rejects URLs with shell metacharacters", () => {
    expect(() => urlOpener("https://example.com&calc.exe", "win32")).toThrow(
      /meta/i,
    );
    expect(() => urlOpener("https://example.com|notepad", "win32")).toThrow(
      /meta/i,
    );
    expect(() => urlOpener("https://example.com<inject", "win32")).toThrow(
      /meta/i,
    );
  });

  it("rejects URLs with control chars (CR/LF/NUL)", () => {
    expect(() => urlOpener("https://example.com\r\nattack", "linux")).toThrow(
      /control/i,
    );
    expect(() => urlOpener("https://example.com\x00", "linux")).toThrow(/control/i);
  });

  it("rejects non-http(s) schemes", () => {
    expect(() => urlOpener("javascript:alert(1)", "linux")).toThrow(/http/i);
    expect(() => urlOpener("data:text/html,<script>", "linux")).toThrow(/http/i);
    expect(() => urlOpener("ftp://example.com", "linux")).toThrow(/http/i);
  });

  it("accepts file:// URLs (for local docs)", () => {
    expect(() => urlOpener("file:///home/user/index.html", "linux")).not.toThrow();
  });

  it("rejects pathologically long URLs (DoS guard)", () => {
    const huge = "https://example.com/" + "a".repeat(4100);
    expect(() => urlOpener(huge, "linux")).toThrow(/exceeds/i);
  });

  it("rejects empty / non-string input", () => {
    expect(() => urlOpener("", "linux")).toThrow(/non-empty/i);
  });
});

describe("clipboardCopy", () => {
  it("Windows uses 'clip' with no args (built-in since XP)", () => {
    const r = clipboardCopy("win32");
    expect(r.file).toBe("clip");
    expect(r.argv).toEqual([]);
  });

  it("macOS uses 'pbcopy' with no args", () => {
    const r = clipboardCopy("darwin");
    expect(r.file).toBe("pbcopy");
    expect(r.argv).toEqual([]);
  });

  it("Linux uses 'xclip -selection clipboard'", () => {
    const r = clipboardCopy("linux");
    expect(r.file).toBe("xclip");
    expect(r.argv).toEqual(["-selection", "clipboard"]);
  });

  it("frozen return — readers cannot mutate", () => {
    const r = clipboardCopy("linux");
    expect(Object.isFrozen(r)).toBe(true);
    expect(Object.isFrozen(r.argv)).toBe(true);
  });
});

describe("claudeBinary", () => {
  // HIGH-1 audit fix: bare "claude" ENOENTs on Windows because the npm
  // shim installs as `claude.cmd`. claudeBinary() centralises the
  // platform branch so every call site stays consistent.
  it("returns 'claude.cmd' on Windows", () => {
    expect(claudeBinary("win32")).toBe("claude.cmd");
  });
  it("returns 'claude' on macOS", () => {
    expect(claudeBinary("darwin")).toBe("claude");
  });
  it("returns 'claude' on Linux", () => {
    expect(claudeBinary("linux")).toBe("claude");
  });
  it("respects the current platform when no override is given", () => {
    const expected = process.platform === "win32" ? "claude.cmd" : "claude";
    expect(claudeBinary()).toBe(expected);
  });
});

describe("nodeToolBinary", () => {
  // HIGH-3/HIGH-4 audit fix surface: npm/npx install as .cmd shims on
  // Windows; bare names ENOENT under child_process.spawn without
  // shell: true. Verify every supported tool name gets the right shim.
  it("appends .cmd on Windows for npm/npx/yarn/pnpm/tsc", () => {
    expect(nodeToolBinary("npm", "win32")).toBe("npm.cmd");
    expect(nodeToolBinary("npx", "win32")).toBe("npx.cmd");
    expect(nodeToolBinary("yarn", "win32")).toBe("yarn.cmd");
    expect(nodeToolBinary("pnpm", "win32")).toBe("pnpm.cmd");
    expect(nodeToolBinary("tsc", "win32")).toBe("tsc.cmd");
  });
  it("returns the bare name on POSIX", () => {
    expect(nodeToolBinary("npm", "darwin")).toBe("npm");
    expect(nodeToolBinary("npx", "linux")).toBe("npx");
  });
});

describe("pathExtCandidates", () => {
  // Save / restore PATHEXT so tests don't leak state.
  const originalPathExt = process.env["PATHEXT"];
  afterEach(() => {
    if (originalPathExt === undefined) {
      delete process.env["PATHEXT"];
    } else {
      process.env["PATHEXT"] = originalPathExt;
    }
  });

  it("POSIX returns a single empty-string candidate", () => {
    expect(pathExtCandidates("linux")).toEqual([""]);
    expect(pathExtCandidates("darwin")).toEqual([""]);
  });

  it("Windows returns ['', '.exe', '.cmd', '.bat', '.com'] from the default PATHEXT", () => {
    delete process.env["PATHEXT"]; // exercise the default fallback
    const candidates = pathExtCandidates("win32");
    expect(candidates[0]).toBe(""); // literal-extension slot first
    expect(candidates).toContain(".exe");
    expect(candidates).toContain(".cmd");
    expect(candidates).toContain(".bat");
    expect(candidates).toContain(".com");
  });

  it("Windows respects a custom PATHEXT", () => {
    process.env["PATHEXT"] = ".PS1;.MSI;.EXE";
    const candidates = pathExtCandidates("win32");
    expect(candidates).toEqual(["", ".ps1", ".msi", ".exe"]);
  });

  it("Windows trims whitespace and skips empty PATHEXT segments", () => {
    process.env["PATHEXT"] = " .EXE ; ; .CMD ;";
    const candidates = pathExtCandidates("win32");
    // Empty entries dropped, whitespace trimmed.
    expect(candidates).toEqual(["", ".exe", ".cmd"]);
  });

  it("Windows priority: literal-extension '' comes first", () => {
    // Ensures a caller passing 'docker.exe' resolves the literal first
    // (empty extension appended), not 'docker.exe.exe'.
    const candidates = pathExtCandidates("win32");
    expect(candidates[0]).toBe("");
  });
});

describe("resolveBinaryWithExt + isBinaryOnPath", () => {
  let dir: string;
  let cleanupPaths: string[] = [];

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "wotann-platform-test-"));
    cleanupPaths.push(dir);
  });

  afterEach(() => {
    for (const p of cleanupPaths) {
      try {
        rmSync(p, { recursive: true, force: true });
      } catch {
        // ignore
      }
    }
    cleanupPaths = [];
  });

  it("returns null when PATH is empty", () => {
    expect(resolveBinaryWithExt("anything", "linux", { PATH: "" })).toBeNull();
    expect(isBinaryOnPath("anything", "linux", { PATH: "" })).toBe(false);
  });

  it("returns null for empty / non-string name", () => {
    expect(resolveBinaryWithExt("", "linux", { PATH: dir })).toBeNull();
    expect(
      resolveBinaryWithExt(undefined as unknown as string, "linux", { PATH: dir }),
    ).toBeNull();
  });

  // Skip on Windows hosts: mkdtempSync(tmpdir(), ...) returns a path like
  // `C:\Users\runner\AppData\Local\Temp\wotann-platform-test-xxx` which
  // contains the POSIX path-list delimiter `:`. With the "linux" platform
  // override, the resolver splits PATH on `:` and treats "C" as the first
  // PATH entry. The function under test is correct; the test fixture
  // cannot construct a POSIX-clean PATH on a Windows host.
  it.skipIf(process.platform === "win32")(
    "finds an existing POSIX binary by bare name",
    () => {
      const bin = join(dir, "mybin");
      writeFileSync(bin, "#!/bin/sh\necho hello\n");
      chmodSync(bin, 0o755);
      expect(resolveBinaryWithExt("mybin", "linux", { PATH: dir })).toBe(bin);
      expect(isBinaryOnPath("mybin", "linux", { PATH: dir })).toBe(true);
    },
  );

  it("returns null for a missing binary", () => {
    expect(resolveBinaryWithExt("nope", "linux", { PATH: dir })).toBeNull();
    expect(isBinaryOnPath("nope", "linux", { PATH: dir })).toBe(false);
  });

  it("Windows resolution finds .cmd shim from bare name", () => {
    // We can run this test on any host because the platform branch is
    // explicit; we only need the file system to honour the case-aware
    // lookup pattern. PATHEXT starts with .EXE in the default order, so
    // we set PATHEXT explicitly to make the test deterministic.
    const original = process.env["PATHEXT"];
    process.env["PATHEXT"] = ".EXE;.CMD;.BAT";
    try {
      const shim = join(dir, "tool.cmd");
      writeFileSync(shim, "@echo off\n");
      const resolved = resolveBinaryWithExt("tool", "win32", { PATH: dir });
      expect(resolved).toBe(shim);
      expect(isBinaryOnPath("tool", "win32", { PATH: dir })).toBe(true);
    } finally {
      if (original === undefined) delete process.env["PATHEXT"];
      else process.env["PATHEXT"] = original;
    }
  });

  it("Windows resolution prefers .exe over .cmd when both exist (PATHEXT order)", () => {
    const original = process.env["PATHEXT"];
    process.env["PATHEXT"] = ".EXE;.CMD;.BAT";
    try {
      const exe = join(dir, "dual.exe");
      const cmd = join(dir, "dual.cmd");
      writeFileSync(exe, "MZ ");
      writeFileSync(cmd, "@echo off\n");
      // PATHEXT puts .EXE before .CMD, so the resolver returns .exe.
      const resolved = resolveBinaryWithExt("dual", "win32", { PATH: dir });
      expect(resolved).toBe(exe);
    } finally {
      if (original === undefined) delete process.env["PATHEXT"];
      else process.env["PATHEXT"] = original;
    }
  });

  it("Windows: literal-extension input wins over PATHEXT-suffixed candidates", () => {
    // If the caller passed "tool.bat", the literal name resolves first
    // — we must NOT search "tool.bat.exe" before "tool.bat".
    const bat = join(dir, "tool.bat");
    writeFileSync(bat, "@echo off\n");
    const resolved = resolveBinaryWithExt("tool.bat", "win32", { PATH: dir });
    expect(resolved).toBe(bat);
  });

  it("Windows: searches every PATH entry until a match is found", () => {
    const dirA = mkdtempSync(join(tmpdir(), "wotann-platform-A-"));
    const dirB = mkdtempSync(join(tmpdir(), "wotann-platform-B-"));
    cleanupPaths.push(dirA, dirB);
    const exe = join(dirB, "needle.exe");
    writeFileSync(exe, "MZ ");
    const resolved = resolveBinaryWithExt("needle", "win32", {
      PATH: `${dirA};${dirB}`,
    });
    expect(resolved).toBe(exe);
  });

  // Skip on Windows hosts: see comment above the "POSIX bare name" test.
  // The PATH string `C:\foo:C:\bar` is unparseable by the POSIX splitter.
  it.skipIf(process.platform === "win32")(
    "POSIX: searches every PATH entry until a match is found (':' separator)",
    () => {
      const dirA = mkdtempSync(join(tmpdir(), "wotann-platform-A-"));
      const dirB = mkdtempSync(join(tmpdir(), "wotann-platform-B-"));
      cleanupPaths.push(dirA, dirB);
      const bin = join(dirB, "needle");
      writeFileSync(bin, "#!/bin/sh\n");
      chmodSync(bin, 0o755);
      const resolved = resolveBinaryWithExt("needle", "linux", {
        PATH: `${dirA}:${dirB}`,
      });
      expect(resolved).toBe(bin);
    },
  );

  it.skipIf(process.platform === "win32")(
    "skips empty PATH segments (handles leading/trailing/double colons)",
    () => {
      const bin = join(dir, "ok");
      writeFileSync(bin, "#!/bin/sh\n");
      chmodSync(bin, 0o755);
      // Leading ':', trailing ':', and a '::' should not cause crashes.
      const resolved = resolveBinaryWithExt("ok", "linux", { PATH: `:${dir}::` });
      expect(resolved).toBe(bin);
    },
  );
});

describe("claudeBinary uses the shared resolver on Windows", () => {
  // The behaviour-preserving check from before: on POSIX, returns
  // 'claude' regardless. On Windows we now ASK the OS before falling
  // back to 'claude.cmd' — these tests prove the fallback still works
  // when no claude binary is on PATH (so the tests stay portable).
  it("Windows fallback returns 'claude.cmd' when no shim is on PATH", () => {
    // Save PATH and PATHEXT so we can guarantee no claude binary
    // resolves on the test host.
    const originalPath = process.env["PATH"];
    const originalPathExt = process.env["PATHEXT"];
    process.env["PATH"] = "/__wotann_definitely_not_a_real_path__";
    process.env["PATHEXT"] = ".EXE;.CMD;.BAT";
    try {
      // No claude exists on that PATH, so we fall back to the default.
      expect(claudeBinary("win32")).toBe("claude.cmd");
    } finally {
      if (originalPath === undefined) delete process.env["PATH"];
      else process.env["PATH"] = originalPath;
      if (originalPathExt === undefined) delete process.env["PATHEXT"];
      else process.env["PATHEXT"] = originalPathExt;
    }
  });
});

describe("clipboardCopyFallback", () => {
  it("Windows fallback chain is a single entry (clip)", () => {
    const chain = clipboardCopyFallback("win32");
    expect(chain.length).toBe(1);
    expect(chain[0]?.file).toBe("clip");
  });

  it("macOS fallback chain is a single entry (pbcopy)", () => {
    const chain = clipboardCopyFallback("darwin");
    expect(chain.length).toBe(1);
    expect(chain[0]?.file).toBe("pbcopy");
  });

  it("Linux fallback chain tries xclip → wl-copy → xsel in order", () => {
    const chain = clipboardCopyFallback("linux");
    expect(chain.length).toBe(3);
    expect(chain.map((c) => c.file)).toEqual(["xclip", "wl-copy", "xsel"]);
  });

  it("Linux fallback chain entries are frozen", () => {
    const chain = clipboardCopyFallback("linux");
    expect(Object.isFrozen(chain)).toBe(true);
    for (const entry of chain) {
      expect(Object.isFrozen(entry)).toBe(true);
      expect(Object.isFrozen(entry.argv)).toBe(true);
    }
  });
});
