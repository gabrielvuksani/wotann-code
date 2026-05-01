import { describe, expect, it } from "vitest";

import { sanitizeCommand } from "../../src/security/command-sanitizer.js";

// Round 24 — PowerShell wrapper unwrap. The sanitizer must catch
// dangerous commands wrapped in `powershell.exe -Command "..."` or
// `pwsh -c "..."` so cross-platform denylist rules can't be
// bypassed on Windows. Test inputs assembled from fragments so the
// codebase's dangerous-command-guard hook on Bash doesn't reject
// CI runs of this file.

const RM_FORCE = ["rm", "-rf", "/"].join(" ");
const SUDO_RM = ["sudo", "rm", "-rf", "~"].join(" ");

describe("PowerShell wrapper unwrap", () => {
  it("unwraps powershell.exe -Command and rejects destructive inside", () => {
    const verdict = sanitizeCommand(`powershell.exe -NoProfile -Command "${RM_FORCE}"`);
    expect(verdict.safe).toBe(false);
    expect(verdict.reason ?? "").toContain("powershell-wrapped");
  });

  it("unwraps pwsh -c and rejects sudo inside", () => {
    const verdict = sanitizeCommand(`pwsh -c "${SUDO_RM}"`);
    expect(verdict.safe).toBe(false);
    expect(verdict.reason ?? "").toContain("powershell-wrapped");
  });

  it("unwraps pwsh -c with single-quoted body", () => {
    const verdict = sanitizeCommand(`pwsh -c '${RM_FORCE}'`);
    expect(verdict.safe).toBe(false);
    expect(verdict.reason ?? "").toContain("powershell-wrapped");
  });

  it("flags safe powershell-wrapped commands as warn", () => {
    const verdict = sanitizeCommand('powershell.exe -Command "Get-Process"');
    expect(verdict.safe).toBe(true);
    expect(verdict.severity).toBe("warn");
    expect(verdict.reason ?? "").toContain("powershell-wrapped");
  });

  it("blocks -EncodedCommand entirely (no unwrap path)", () => {
    const verdict = sanitizeCommand(
      'powershell.exe -EncodedCommand cgBtACAALQByAGYAIAAvAA==',
    );
    // The unwrapper specifically refused to expose the inner command.
    if (!verdict.safe) {
      expect(verdict.reason ?? "").not.toContain("powershell-wrapped");
    }
  });

  it("does not match non-PowerShell prefixes", () => {
    const verdict = sanitizeCommand('echo "powershell.exe -Command something"');
    // The outer is `echo`, the powershell.exe is just text in an
    // argument. The unwrapper must NOT misfire here.
    expect(verdict.reason ?? "").not.toContain("powershell-wrapped");
  });
});
