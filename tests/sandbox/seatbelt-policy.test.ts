import { describe, it, expect } from "vitest";
import {
  buildPolicy,
  renderSbpl,
  parseSbpl,
  READ_ONLY_WORKSPACE_POLICY,
  READ_WRITE_WORKSPACE_POLICY,
  NET_OFFLINE_POLICY,
  INSTALL_POLICY,
  type SeatbeltAllow,
  type SeatbeltPolicy,
} from "../../src/sandbox/seatbelt-policy.js";

const WS = "/Users/me/work";

// ── buildPolicy ───────────────────────────────────────

describe("buildPolicy", () => {
  it("defaults to deny-default with no rules", () => {
    const p = buildPolicy();
    expect(p.version).toBe(1);
    expect(p.defaultDeny).toBe(true);
    expect(p.allows.length).toBe(0);
  });

  it("freezes the returned policy and its allow list", () => {
    const p = buildPolicy({ allows: [{ kind: "process-fork" }] });
    expect(Object.isFrozen(p)).toBe(true);
    expect(Object.isFrozen(p.allows)).toBe(true);
  });

  it("rejects subpath containing a double quote", () => {
    expect(() =>
      buildPolicy({
        allows: [{ kind: "file-read*", subpath: '/etc/"; rm -rf /' }],
      }),
    ).toThrow(/forbidden character/);
  });

  it("rejects subpath containing a backslash", () => {
    expect(() =>
      buildPolicy({
        allows: [{ kind: "file-write*", subpath: "/foo\\bar" }],
      }),
    ).toThrow(/forbidden character/);
  });

  it("rejects subpath containing a newline", () => {
    expect(() =>
      buildPolicy({
        allows: [{ kind: "file-read*", subpath: "/foo\nbar" }],
      }),
    ).toThrow(/newline/);
  });

  it("rejects empty subpath", () => {
    expect(() =>
      buildPolicy({ allows: [{ kind: "file-read*", subpath: "" }] }),
    ).toThrow(/must not be empty/);
  });

  it("rejects mach-lookup with no names", () => {
    expect(() =>
      buildPolicy({ allows: [{ kind: "mach-lookup", names: [] }] }),
    ).toThrow(/at least one name/);
  });

  it("rejects network-outbound with bogus protocol", () => {
    expect(() =>
      buildPolicy({
        allows: [
          {
            kind: "network-outbound",
            // intentionally broken — verify build-time rejection
            remote: { protocol: "icmp" as unknown as "tcp", host: "*", port: "443" },
          },
        ],
      }),
    ).toThrow(/protocol must be tcp or udp/);
  });
});

// ── renderSbpl ────────────────────────────────────────

describe("renderSbpl", () => {
  it("emits version + deny default for an empty policy", () => {
    const out = renderSbpl(buildPolicy());
    const lines = out.trimEnd().split("\n");
    expect(lines).toEqual(["(version 1)", "(deny default)"]);
  });

  it("emits (allow default) when defaultDeny is false", () => {
    const out = renderSbpl(buildPolicy({ defaultDeny: false }));
    expect(out).toContain("(allow default)");
    expect(out).not.toContain("(deny default)");
  });

  it("renders each allow kind canonically", () => {
    const allows: SeatbeltAllow[] = [
      { kind: "file-read", subpath: "/a" },
      { kind: "file-read*", subpath: "/b" },
      { kind: "file-write*", subpath: "/c" },
      { kind: "process-fork" },
      { kind: "process-exec" },
      { kind: "process-exec", paths: ["/usr/bin/git", "/usr/bin/python3"] },
      { kind: "network-outbound" },
      {
        kind: "network-outbound",
        remote: { protocol: "tcp", host: "*", port: "443" },
      },
      { kind: "system-socket" },
      { kind: "ipc-posix-shm" },
      { kind: "mach-lookup", names: ["com.apple.system.notification_center"] },
    ];
    const out = renderSbpl(buildPolicy({ allows }));
    expect(out).toContain('(allow file-read (subpath "/a"))');
    expect(out).toContain('(allow file-read* (subpath "/b"))');
    expect(out).toContain('(allow file-write* (subpath "/c"))');
    expect(out).toContain("(allow process-fork)");
    expect(out).toMatch(/\(allow process-exec\)/);
    expect(out).toContain(
      '(allow process-exec (literal "/usr/bin/git") (literal "/usr/bin/python3"))',
    );
    expect(out).toMatch(/\(allow network-outbound\)/);
    expect(out).toContain(
      '(allow network-outbound (remote tcp "*:443"))',
    );
    expect(out).toContain("(allow system-socket)");
    expect(out).toContain("(allow ipc-posix-shm)");
    expect(out).toContain(
      '(allow mach-lookup (global-name "com.apple.system.notification_center"))',
    );
  });

  it("trailing newline", () => {
    const out = renderSbpl(buildPolicy());
    expect(out.endsWith("\n")).toBe(true);
  });

  it("rejects unsupported version at render time", () => {
    const bad = { version: 2, defaultDeny: true, allows: [] } as unknown as SeatbeltPolicy;
    expect(() => renderSbpl(bad)).toThrow(/unsupported SBPL version/);
  });
});

// ── parseSbpl ─────────────────────────────────────────

describe("parseSbpl", () => {
  it("parses a minimal deny-default policy", () => {
    const r = parseSbpl("(version 1)\n(deny default)\n");
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.policy.defaultDeny).toBe(true);
      expect(r.policy.allows.length).toBe(0);
    }
  });

  it("parses (allow default)", () => {
    const r = parseSbpl("(version 1)\n(allow default)\n");
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.policy.defaultDeny).toBe(false);
  });

  it("ignores ; comments and extra whitespace", () => {
    const src = `;; header comment
      (version 1)   ;; trailing
      (deny default)
      (allow process-fork)  ; inline
    `;
    const r = parseSbpl(src);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.policy.allows).toHaveLength(1);
      expect(r.policy.allows[0]).toEqual({ kind: "process-fork" });
    }
  });

  it("returns ok:false on missing (version 1)", () => {
    const r = parseSbpl("(deny default)\n");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/version/);
  });

  it("returns ok:false on unbalanced parens", () => {
    const r = parseSbpl("(version 1)\n(deny default\n");
    expect(r.ok).toBe(false);
  });

  it("returns ok:false on unknown allow kind", () => {
    const r = parseSbpl("(version 1)\n(deny default)\n(allow telepathy)\n");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/unknown allow kind/);
  });

  it("rejects backslash inside string literals", () => {
    const r = parseSbpl(
      '(version 1)\n(deny default)\n(allow file-read* (subpath "/a\\b"))\n',
    );
    expect(r.ok).toBe(false);
  });
});

// ── round-trip ────────────────────────────────────────

describe("buildPolicy + renderSbpl round-trip via parseSbpl", () => {
  function roundTrip(p: SeatbeltPolicy): void {
    const text = renderSbpl(p);
    const parsed = parseSbpl(text);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    // Re-render from the parsed form and check structural equality.
    expect(renderSbpl(parsed.policy)).toBe(text);
    expect(parsed.policy.defaultDeny).toBe(p.defaultDeny);
    expect(parsed.policy.allows.length).toBe(p.allows.length);
  }

  it("round-trips an empty deny-default policy", () => {
    roundTrip(buildPolicy());
  });

  it("round-trips an allow-default policy", () => {
    roundTrip(buildPolicy({ defaultDeny: false }));
  });

  it("round-trips every preset", () => {
    roundTrip(READ_ONLY_WORKSPACE_POLICY(WS));
    roundTrip(READ_WRITE_WORKSPACE_POLICY(WS));
    roundTrip(NET_OFFLINE_POLICY(WS));
    roundTrip(INSTALL_POLICY(WS));
  });

  it("round-trips a hand-crafted policy hitting every kind", () => {
    const p = buildPolicy({
      allows: [
        { kind: "file-read", subpath: "/a" },
        { kind: "file-read*", subpath: "/b" },
        { kind: "file-write*", subpath: "/c" },
        { kind: "process-fork" },
        { kind: "process-exec" },
        { kind: "process-exec", paths: ["/usr/bin/git"] },
        { kind: "network-outbound" },
        {
          kind: "network-outbound",
          remote: { protocol: "udp", host: "10.0.0.1", port: "53" },
        },
        { kind: "system-socket" },
        { kind: "ipc-posix-shm" },
        { kind: "mach-lookup", names: ["com.apple.test", "com.apple.other"] },
      ],
    });
    roundTrip(p);
  });

  it("preserves allow order after round-trip", () => {
    const allows: SeatbeltAllow[] = [
      { kind: "file-read*", subpath: "/z" },
      { kind: "file-read*", subpath: "/a" },
      { kind: "process-fork" },
    ];
    const text = renderSbpl(buildPolicy({ allows }));
    const parsed = parseSbpl(text);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.policy.allows.map((a) => a.kind)).toEqual([
      "file-read*",
      "file-read*",
      "process-fork",
    ]);
    expect(parsed.policy.allows[0]).toMatchObject({ subpath: "/z" });
    expect(parsed.policy.allows[1]).toMatchObject({ subpath: "/a" });
  });
});

// ── presets render without error ──────────────────────

describe("preset policies", () => {
  it("READ_ONLY_WORKSPACE_POLICY renders and contains workspace read", () => {
    const out = renderSbpl(READ_ONLY_WORKSPACE_POLICY(WS));
    expect(out).toContain(`(allow file-read* (subpath "${WS}"))`);
    expect(out).not.toContain(`(allow file-write* (subpath "${WS}"))`);
    expect(out).not.toContain("(allow network-outbound");
  });

  it("READ_WRITE_WORKSPACE_POLICY allows write but not network", () => {
    const out = renderSbpl(READ_WRITE_WORKSPACE_POLICY(WS));
    expect(out).toContain(`(allow file-write* (subpath "${WS}"))`);
    expect(out).not.toContain("(allow network-outbound");
  });

  it("NET_OFFLINE_POLICY allows tmp + workspace, no network, no system-socket", () => {
    const out = renderSbpl(NET_OFFLINE_POLICY(WS, "/tmp"));
    expect(out).toContain(`(allow file-write* (subpath "${WS}"))`);
    expect(out).toContain('(allow file-write* (subpath "/tmp"))');
    expect(out).not.toContain("(allow network-outbound");
    expect(out).not.toContain("(allow system-socket)");
  });

  it("INSTALL_POLICY allows tcp 443 outbound only", () => {
    const out = renderSbpl(INSTALL_POLICY(WS));
    expect(out).toContain(
      '(allow network-outbound (remote tcp "*:443"))',
    );
    expect(out).not.toMatch(/remote tcp "\*:80"/);
  });

  it("each preset's defaultDeny is true", () => {
    for (const p of [
      READ_ONLY_WORKSPACE_POLICY(WS),
      READ_WRITE_WORKSPACE_POLICY(WS),
      NET_OFFLINE_POLICY(WS),
      INSTALL_POLICY(WS),
    ]) {
      expect(p.defaultDeny).toBe(true);
    }
  });

  it("presets reject malicious workspace strings at build time", () => {
    expect(() => READ_ONLY_WORKSPACE_POLICY('/tmp"; (allow default')).toThrow(
      /forbidden character/,
    );
  });
});
