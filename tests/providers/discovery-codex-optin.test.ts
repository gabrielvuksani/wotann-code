/**
 * Regression guard for #18 — Codex/ChatGPT subscription is now
 * EXPLICIT-OPT-IN, never a silent on-device scrape.
 *
 * User directive (2026-05-18) + web research: OpenAI sanctions
 * subscription OAuth in third-party tools for PERSONAL dev use, but
 * only the EXPLICIT path. discoverProviders() used to read the Codex
 * CLI's own ~/.codex/auth.json unconditionally — so a user who ran
 * the Codex CLI for anything got a ChatGPT-subscription provider
 * auto-registered with zero WOTANN intent. Now WOTANN reads that file
 * ONLY when the user explicitly opted in (a ~/.wotann/codex.optin.json
 * marker written by `wotann login codex`) OR set CODEX_API_KEY.
 *
 * If discovery starts registering codex from a stray auth.json again,
 * this goes red.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { discoverProviders } from "../../src/providers/discovery.js";

const CODEX_AUTH_JSON = JSON.stringify({ tokens: { access_token: "codex-oauth-test-token" } });

describe("discoverProviders: Codex is explicit-opt-in only", () => {
  let tmp: string;
  let codexAuthPath: string;
  let wotannHome: string;

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "wotann-codex-optin-"));
    codexAuthPath = join(tmp, "codex-auth.json");
    wotannHome = join(tmp, "wotann-home");
    mkdirSync(wotannHome, { recursive: true });
    // Isolate: blank every auth env so ONLY the codex paths are live.
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN", "");
    vi.stubEnv("OPENAI_API_KEY", "");
    vi.stubEnv("CODEX_API_KEY", "");
    vi.stubEnv("CODEX_AUTH_JSON_PATH", codexAuthPath);
    vi.stubEnv("WOTANN_HOME", wotannHome);
    vi.stubEnv("COPILOT_GITHUB_TOKEN", "");
    vi.stubEnv("GH_TOKEN", "");
    vi.stubEnv("GITHUB_TOKEN", "");
    vi.stubEnv("WOTANN_DISABLE_PUBLIC", "1");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(tmp, { recursive: true, force: true });
  });

  const codexEntries = (ps: readonly { provider: string }[]) =>
    ps.filter((p) => p.provider === "codex");

  it("does NOT register codex from a stray ~/.codex/auth.json without explicit opt-in", async () => {
    writeFileSync(codexAuthPath, CODEX_AUTH_JSON); // CLI auth file present
    // no marker, no CODEX_API_KEY
    const providers = await discoverProviders();
    expect(codexEntries(providers)).toEqual([]);
  });

  it("DOES register codex when the explicit opt-in marker exists", async () => {
    writeFileSync(codexAuthPath, CODEX_AUTH_JSON);
    writeFileSync(
      join(wotannHome, "codex.optin.json"),
      JSON.stringify({ optedInAt: new Date().toISOString() }),
    );
    const providers = await discoverProviders();
    const codex = codexEntries(providers);
    expect(codex).toHaveLength(1);
    expect(codex[0]?.provider).toBe("codex");
  });

  it("still registers codex from an explicit CODEX_API_KEY (no marker, no auth file)", async () => {
    vi.stubEnv("CODEX_API_KEY", "codex-explicit-key");
    const providers = await discoverProviders();
    expect(codexEntries(providers)).toHaveLength(1);
  });

  it("does NOT register codex when the marker exists but there is no auth file or key", async () => {
    writeFileSync(
      join(wotannHome, "codex.optin.json"),
      JSON.stringify({ optedInAt: new Date().toISOString() }),
    );
    // marker present, but nothing to read (no ~/.codex/auth.json, no key)
    const providers = await discoverProviders();
    expect(codexEntries(providers)).toEqual([]);
  });
});
