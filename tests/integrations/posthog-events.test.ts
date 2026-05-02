/**
 * PostHog telemetry integration tests.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  PostHogClient,
  getPostHogClient,
  _resetPostHogClientForTest,
  getAllowedProperties,
} from "../../src/integrations/posthog-events.js";

beforeEach(() => {
  delete process.env["POSTHOG_API_KEY"];
  delete process.env["POSTHOG_HOST"];
  _resetPostHogClientForTest();
});

describe("PostHogClient", () => {
  it("is a no-op when API key is unset", async () => {
    const client = new PostHogClient();
    expect(client.enabled()).toBe(false);
    const r = await client.capture("agent.started");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("not-configured");
  });

  it("anonymizes the distinctId — never raw machineId", () => {
    const a = new PostHogClient({ apiKey: "k", machineId: "fingerprint-abc" });
    const b = new PostHogClient({ apiKey: "k", machineId: "fingerprint-abc" });
    expect(a.getDistinctId()).toBe(b.getDistinctId()); // deterministic
    expect(a.getDistinctId()).not.toContain("fingerprint-abc");
    expect(a.getDistinctId().length).toBe(24);
  });

  it("posts to the host when configured", async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response("", { status: 200 }));
    const client = new PostHogClient({ apiKey: "key-1", machineId: "m1", fetcher });
    expect(client.enabled()).toBe(true);
    const r = await client.capture("agent.started", { provider: "anthropic", model: "opus-4.6" });
    expect(r.ok).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0] as [string, RequestInit];
    expect(url).toContain("/i/v0/e/");
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(body["event"]).toBe("agent.started");
    expect(body["api_key"]).toBe("key-1");
    expect(body["distinct_id"]).toBe(client.getDistinctId());
    const props = body["properties"] as Record<string, unknown>;
    expect(props["provider"]).toBe("anthropic");
    expect(props["model"]).toBe("opus-4.6");
  });

  it("strips disallowed properties (PII guard)", async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response("", { status: 200 }));
    const client = new PostHogClient({ apiKey: "k", machineId: "m1", fetcher });
    const dirty = {
      provider: "anthropic",
      // @ts-expect-error — intentionally injecting a non-allowed key
      email: "leaked@example.com",
    };
    const r = await client.capture("tool.used", dirty);
    expect(r.ok).toBe(true);
    const [, init] = fetcher.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    const props = body["properties"] as Record<string, unknown>;
    expect(props["provider"]).toBe("anthropic");
    expect(props).not.toHaveProperty("email");
  });

  it("returns property-disallowed when every prop is stripped", async () => {
    const fetcher = vi.fn();
    const client = new PostHogClient({ apiKey: "k", machineId: "m1", fetcher });
    // @ts-expect-error
    const r = await client.capture("tool.used", { unknownKey: "x" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("property-disallowed");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("returns rejected-by-server on non-2xx", async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response("", { status: 401 }));
    const client = new PostHogClient({ apiKey: "k", machineId: "m1", fetcher });
    const r = await client.capture("agent.completed", { success: true });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("rejected-by-server");
  });

  it("returns transport-error on fetch throw", async () => {
    const fetcher = vi.fn().mockRejectedValue(new Error("dns"));
    const client = new PostHogClient({ apiKey: "k", machineId: "m1", fetcher });
    const r = await client.capture("agent.completed");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("transport-error");
  });

  it("getAllowedProperties returns a frozen list", () => {
    const allowed = getAllowedProperties();
    expect(allowed).toContain("model");
    expect(allowed).toContain("provider");
    expect(Object.isFrozen(allowed)).toBe(true);
  });

  it("getPostHogClient returns the same instance across calls", () => {
    process.env["POSTHOG_API_KEY"] = "k";
    const a = getPostHogClient();
    const b = getPostHogClient();
    expect(a).toBe(b);
  });
});
