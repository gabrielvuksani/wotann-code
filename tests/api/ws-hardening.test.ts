/**
 * Unit tests for ws-hardening (hermes 585d677 + f98b5d0).
 *
 * Coverage:
 *   - Loopback always allowed.
 *   - Non-loopback denied without env flag.
 *   - Non-loopback allowed with WOTANN_ALLOW_INSECURE_WS=1 / =true.
 *   - Invalid scheme / malformed URL rejected.
 *   - 127.0.0.0/8 is loopback.
 *   - wsBackoff: exponential growth, cap, full-jitter.
 *   - wsBackoff: handles attempt < 1, large attempts (no Infinity).
 */

import { describe, expect, it } from "vitest";
import {
  withInsecureWsAllowance,
  wsBackoff,
} from "../../src/api/ws-hardening.js";

describe("withInsecureWsAllowance", () => {
  it("allows loopback localhost without env flag", () => {
    const r = withInsecureWsAllowance({ target: "ws://localhost:8080/ws", env: {} });
    expect(r.allow).toBe(true);
    expect(r.reason).toBe("loopback");
  });

  it("allows 127.0.0.1 without env flag", () => {
    const r = withInsecureWsAllowance({ target: "ws://127.0.0.1:9000/", env: {} });
    expect(r.allow).toBe(true);
  });

  it("allows 127.0.0.5 (within 127.0.0.0/8)", () => {
    const r = withInsecureWsAllowance({ target: "ws://127.0.0.5/", env: {} });
    expect(r.allow).toBe(true);
  });

  it("allows IPv6 ::1", () => {
    const r = withInsecureWsAllowance({ target: "ws://[::1]:8080/", env: {} });
    expect(r.allow).toBe(true);
  });

  it("denies non-loopback without env flag", () => {
    const r = withInsecureWsAllowance({
      target: "ws://192.168.1.10:8080/ws",
      env: {},
    });
    expect(r.allow).toBe(false);
    expect(r.reason).toBe("non-loopback-blocked");
  });

  it("allows non-loopback when WOTANN_ALLOW_INSECURE_WS=1", () => {
    const r = withInsecureWsAllowance({
      target: "ws://192.168.1.10:8080/ws",
      env: { WOTANN_ALLOW_INSECURE_WS: "1" },
    });
    expect(r.allow).toBe(true);
    expect(r.reason).toBe("insecure-allowed");
  });

  it("allows non-loopback when WOTANN_ALLOW_INSECURE_WS=true", () => {
    const r = withInsecureWsAllowance({
      target: "ws://example.com/",
      env: { WOTANN_ALLOW_INSECURE_WS: "true" },
    });
    expect(r.allow).toBe(true);
  });

  it("rejects http/https targets", () => {
    const r = withInsecureWsAllowance({
      target: "https://localhost/",
      env: { WOTANN_ALLOW_INSECURE_WS: "1" },
    });
    expect(r.allow).toBe(false);
    expect(r.reason).toBe("invalid-target");
  });

  it("rejects malformed URLs", () => {
    const r = withInsecureWsAllowance({ target: "not a url", env: {} });
    expect(r.allow).toBe(false);
    expect(r.reason).toBe("invalid-target");
  });

  it("treats env value 'no' / '' as disabled", () => {
    const r1 = withInsecureWsAllowance({
      target: "ws://example.com/",
      env: { WOTANN_ALLOW_INSECURE_WS: "no" },
    });
    expect(r1.allow).toBe(false);
    const r2 = withInsecureWsAllowance({
      target: "ws://example.com/",
      env: { WOTANN_ALLOW_INSECURE_WS: "" },
    });
    expect(r2.allow).toBe(false);
  });
});

describe("wsBackoff", () => {
  // Use a fixed RNG that returns 1.0 to surface the worst-case ceiling.
  const fullCeil = () => 0.9999999;
  const halfCeil = () => 0.5;

  it("first attempt is bounded by baseMs", () => {
    const ms = wsBackoff({ attempt: 1, baseMs: 250, maxMs: 30_000, rng: fullCeil });
    expect(ms).toBeGreaterThanOrEqual(0);
    expect(ms).toBeLessThanOrEqual(250);
  });

  it("grows exponentially before the cap", () => {
    const a3 = wsBackoff({ attempt: 3, baseMs: 250, maxMs: 30_000, rng: fullCeil });
    expect(a3).toBeLessThanOrEqual(1000);
    const a5 = wsBackoff({ attempt: 5, baseMs: 250, maxMs: 30_000, rng: fullCeil });
    expect(a5).toBeLessThanOrEqual(4000);
    expect(a5).toBeGreaterThan(a3 - 1);
  });

  it("caps at maxMs", () => {
    const ms = wsBackoff({ attempt: 50, baseMs: 250, maxMs: 5000, rng: fullCeil });
    expect(ms).toBeLessThanOrEqual(5000);
  });

  it("never returns Infinity even on huge attempts", () => {
    const ms = wsBackoff({ attempt: 10_000, baseMs: 1, maxMs: 1000, rng: fullCeil });
    expect(Number.isFinite(ms)).toBe(true);
    expect(ms).toBeLessThanOrEqual(1000);
  });

  it("returns 0 when rng returns 0 (full-jitter floor)", () => {
    const ms = wsBackoff({ attempt: 5, baseMs: 250, maxMs: 30_000, rng: () => 0 });
    expect(ms).toBe(0);
  });

  it("clamps attempt < 1 up to 1", () => {
    const ms = wsBackoff({ attempt: 0, baseMs: 100, maxMs: 1000, rng: halfCeil });
    expect(ms).toBeGreaterThanOrEqual(0);
    expect(ms).toBeLessThanOrEqual(100);
  });

  it("is deterministic when rng is fixed", () => {
    const opts = { attempt: 4, baseMs: 250, maxMs: 30_000, rng: halfCeil };
    expect(wsBackoff(opts)).toBe(wsBackoff(opts));
  });
});
