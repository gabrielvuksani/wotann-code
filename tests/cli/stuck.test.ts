import { describe, it, expect } from "vitest";
import { formatStuckReport, type StuckReport } from "../../src/cli/commands/stuck.js";

describe("formatStuckReport", () => {
  it("renders empty processes block with engine-start suggestion", () => {
    const report: StuckReport = {
      processes: [],
      childMap: new Map(),
      socketProbe: { reachable: false, socketPath: "/tmp/wotann/kairos.sock" },
      latestHeartbeat: null,
      suggestions: ["No WOTANN processes detected. Run `wotann engine start` to launch the daemon."],
    };
    const out = formatStuckReport(report);
    expect(out).toContain("No WOTANN processes detected");
    expect(out).toContain("wotann engine start");
    expect(out).toContain("/tmp/wotann/kairos.sock");
  });

  it("includes pid, etime, state, and rss for each process", () => {
    const report: StuckReport = {
      processes: [
        {
          pid: 12345,
          ppid: 1,
          cpu: 12.3,
          rssMb: 256,
          etime: "00:05:12",
          state: "S",
          command: "node /usr/local/bin/wotann engine",
        },
      ],
      childMap: new Map([[12345, [12346, 12347]]]),
      socketProbe: { reachable: true, socketPath: "/tmp/wotann/kairos.sock" },
      latestHeartbeat: '{"type":"tick","ts":"2026-04-30T20:00:00Z"}',
      suggestions: [],
    };
    const out = formatStuckReport(report);
    expect(out).toContain("pid 12345");
    expect(out).toContain("ppid 1");
    expect(out).toContain("cpu 12.3%");
    expect(out).toContain("rss 256MB");
    expect(out).toContain("00:05:12");
    expect(out).toContain("state S");
    expect(out).toContain("children: 12346, 12347");
    expect(out).toContain("Socket reachable: yes");
    expect(out).toContain("tick");
  });

  it("flags socket unreachable with the underlying error", () => {
    const report: StuckReport = {
      processes: [],
      childMap: new Map(),
      socketProbe: {
        reachable: false,
        socketPath: "/tmp/wotann/kairos.sock",
        error: "ECONNREFUSED",
      },
      latestHeartbeat: null,
      suggestions: [],
    };
    const out = formatStuckReport(report);
    expect(out).toContain("Socket reachable: NO");
    expect(out).toContain("ECONNREFUSED");
  });

  it("renders the suggestions block", () => {
    const report: StuckReport = {
      processes: [],
      childMap: new Map(),
      socketProbe: { reachable: false, socketPath: "/tmp/wotann/kairos.sock" },
      latestHeartbeat: null,
      suggestions: ["Run wotann engine start", "Check ~/.wotann/logs/"],
    };
    const out = formatStuckReport(report);
    expect(out).toContain("Suggestions:");
    expect(out).toContain("Run wotann engine start");
    expect(out).toContain("Check ~/.wotann/logs/");
  });
});
