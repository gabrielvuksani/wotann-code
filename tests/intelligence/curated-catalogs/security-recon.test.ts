import { describe, it, expect } from "vitest";
import {
  SECURITY_RECON,
  SECURITY_RECON_COUNT,
  findReconTool,
  reconByCategory,
} from "../../../src/intelligence/curated-catalogs/security-recon.js";
import {
  AWESOME_HACKING_TOOLS,
  AWESOME_HACKING_COUNT,
  findAwesomeHackingEntry,
  entriesByScope,
} from "../../../src/intelligence/curated-catalogs/awesome-hacking-tools.js";

describe("security-recon catalog", () => {
  it("ships at least 5 entries", () => {
    expect(SECURITY_RECON_COUNT).toBeGreaterThanOrEqual(5);
  });

  it("each entry has a recon-style category, never an exploit-style one", () => {
    for (const e of SECURITY_RECON) {
      expect(e.category).toMatch(
        /^(subdomain-enum|username-osint|metadata|wifi-passive|knowledge|catalog)$/,
      );
    }
  });

  it("findReconTool resolves and returns null for misses", () => {
    expect(findReconTool("maigret")).not.toBeNull();
    expect(findReconTool("metasploit")).toBeNull();
  });

  it("reconByCategory groups", () => {
    expect(reconByCategory("username-osint").length).toBeGreaterThanOrEqual(1);
    expect(reconByCategory("knowledge").length).toBeGreaterThanOrEqual(1);
  });
});

describe("awesome-hacking-tools catalog", () => {
  it("scope is recon/defense only — no exploit kits", () => {
    expect(AWESOME_HACKING_COUNT).toBeGreaterThanOrEqual(8);
    for (const e of AWESOME_HACKING_TOOLS) {
      expect(e.scope).toMatch(/^(osint|defense|audit-passive)$/);
    }
  });

  it("findAwesomeHackingEntry works", () => {
    expect(findAwesomeHackingEntry("audit-tls")?.category).toContain("TLS");
    expect(findAwesomeHackingEntry("nope")).toBeNull();
  });

  it("entriesByScope finds at least one per scope", () => {
    expect(entriesByScope("osint").length).toBeGreaterThan(0);
    expect(entriesByScope("defense").length).toBeGreaterThan(0);
    expect(entriesByScope("audit-passive").length).toBeGreaterThan(0);
  });
});
