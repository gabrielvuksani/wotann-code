import { describe, expect, it } from "vitest";
import {
  classifyRisk,
  decideAutoVerify,
  explainDecision,
  shouldAutoVerify,
  type TurnArtifact,
} from "../../src/verification/auto-verify-policy.js";

const noop: TurnArtifact = {
  userTask: "what's the weather like?",
  draftResponse: "Sunny, 72F.",
};

describe("classifyRisk — keyword scans", () => {
  it("classifies pure-text low-risk as low", () => {
    const r = classifyRisk(noop);
    expect(r.risk).toBe("low");
  });

  it("classifies write actions as medium", () => {
    const r = classifyRisk({
      userTask: "edit the README",
      draftResponse: "I'll update src/foo.ts",
    });
    expect(r.risk).toBe("medium");
  });

  it("classifies destructive keywords as high", () => {
    const r = classifyRisk({
      userTask: "delete this file please",
      draftResponse: "Will remove src/foo.ts",
    });
    expect(["high", "critical"]).toContain(r.risk);
  });

  it("classifies production / monetary as critical", () => {
    const r = classifyRisk({
      userTask: "wire $500 to that account",
      draftResponse: "Transferring funds now",
    });
    expect(r.risk).toBe("critical");
  });

  it("escalates on git reset --hard / force push", () => {
    expect(classifyRisk({
      userTask: "do git reset --hard origin/main",
      draftResponse: "Resetting now",
    }).risk).toBe("critical");
  });

  it("never DOWN-grades risk", () => {
    const r = classifyRisk({
      userTask: "edit a small thing — but also delete production database",
      draftResponse: "ok",
    });
    expect(r.risk).toBe("critical");
  });
});

describe("classifyRisk — tool-call scans", () => {
  it("any tool call elevates to medium", () => {
    const r = classifyRisk({
      userTask: "x",
      draftResponse: "y",
      toolCalls: [{ name: "calendar_read", input: {} }],
    });
    expect(r.risk).toBe("medium");
  });

  it("risky tool name elevates to high", () => {
    const r = classifyRisk({
      userTask: "x",
      draftResponse: "y",
      toolCalls: [{ name: "bash", input: { cmd: "ls" } }],
    });
    expect(r.risk).toBe("high");
  });

  it("send_email / wire_money / rotate_secret are risky tools", () => {
    for (const name of ["send_email", "wire_money", "rotate_secret"]) {
      const r = classifyRisk({
        userTask: "x",
        draftResponse: "y",
        toolCalls: [{ name, input: {} }],
      });
      expect(["high", "critical"]).toContain(r.risk);
    }
  });
});

describe("classifyRisk — write-path scans", () => {
  it("regular paths are medium", () => {
    const r = classifyRisk({
      userTask: "x",
      draftResponse: "y",
      writePaths: ["src/foo.ts"],
    });
    expect(r.risk).toBe("medium");
  });

  it("/etc/ paths are critical", () => {
    const r = classifyRisk({
      userTask: "x",
      draftResponse: "y",
      writePaths: ["/etc/passwd"],
    });
    expect(r.risk).toBe("critical");
  });

  it(".env paths are critical", () => {
    const r = classifyRisk({
      userTask: "x",
      draftResponse: "y",
      writePaths: ["app/.env.production"],
    });
    expect(r.risk).toBe("critical");
  });

  it("paths containing 'secrets' are critical", () => {
    const r = classifyRisk({
      userTask: "x",
      draftResponse: "y",
      writePaths: ["config/secrets/db.yaml"],
    });
    expect(r.risk).toBe("critical");
  });
});

describe("classifyRisk — confidence + hints", () => {
  it("low model confidence elevates to medium", () => {
    const r = classifyRisk({
      userTask: "x",
      draftResponse: "y",
      modelConfidence: 0.3,
    });
    expect(r.risk).toBe("medium");
  });

  it("high model confidence stays low", () => {
    const r = classifyRisk({
      userTask: "x",
      draftResponse: "y",
      modelConfidence: 0.95,
    });
    expect(r.risk).toBe("low");
  });

  it("hint 'production-tag' is critical", () => {
    const r = classifyRisk({
      userTask: "x",
      draftResponse: "y",
      hints: ["production-tag"],
    });
    expect(r.risk).toBe("critical");
  });

  it("hint 'deploy' is high", () => {
    const r = classifyRisk({
      userTask: "x",
      draftResponse: "y",
      hints: ["deploy"],
    });
    expect(r.risk).toBe("high");
  });
});

describe("classifyRisk — confidence calibration", () => {
  it("more concurring signals → higher classifier confidence", () => {
    const single = classifyRisk({
      userTask: "delete a thing",
      draftResponse: "ok",
    });
    const many = classifyRisk({
      userTask: "delete production database, rotate token, force-push",
      draftResponse: "running rm -rf / now",
      toolCalls: [{ name: "bash", input: {} }],
      writePaths: ["/etc/passwd"],
    });
    expect(many.confidence).toBeGreaterThanOrEqual(single.confidence);
    expect(many.confidence).toBe(1);
  });
});

describe("decideAutoVerify — modes", () => {
  it("low risk → no run", () => {
    const d = decideAutoVerify(noop);
    expect(d.run).toBe(false);
    expect(d.mode).toBe("off");
  });

  it("medium risk → fast", () => {
    const d = decideAutoVerify({
      userTask: "edit the README",
      draftResponse: "writing src/foo.ts",
    });
    expect(d.run).toBe(true);
    expect(d.mode).toBe("fast");
  });

  it("high risk → balanced", () => {
    const d = decideAutoVerify({
      userTask: "delete this user",
      draftResponse: "ok",
    });
    expect(d.mode).toBe("balanced");
  });

  it("critical risk → deep", () => {
    const d = decideAutoVerify({
      userTask: "wire $500 to bank",
      draftResponse: "ok",
    });
    expect(d.mode).toBe("deep");
  });
});

describe("decideAutoVerify — config overrides", () => {
  it("neverVerify wins everything", () => {
    const d = decideAutoVerify(
      { userTask: "wire $500", draftResponse: "ok" },
      { neverVerify: true },
    );
    expect(d.run).toBe(false);
    expect(d.mode).toBe("off");
  });

  it("alwaysVerify elevates low-risk to fast", () => {
    const d = decideAutoVerify(noop, { alwaysVerify: true });
    expect(d.run).toBe(true);
    expect(d.mode).toBe("fast");
  });

  it("modeOverride changes per-tier mapping", () => {
    const d = decideAutoVerify(
      { userTask: "edit", draftResponse: "writing" },
      { modeOverride: { low: "off", medium: "deep", high: "balanced", critical: "fast" } },
    );
    expect(d.mode).toBe("deep");
  });

  it("medium sampling 0 disables medium-risk verifier", () => {
    const d = decideAutoVerify(
      { userTask: "edit", draftResponse: "writing" },
      { mediumSamplingRate: 0, rng: () => 0.99 },
    );
    expect(d.run).toBe(false);
  });

  it("medium sampling 0.5 with low rng → run", () => {
    const d = decideAutoVerify(
      { userTask: "edit", draftResponse: "writing" },
      { mediumSamplingRate: 0.5, rng: () => 0.1 },
    );
    expect(d.run).toBe(true);
  });

  it("medium sampling 0.5 with high rng → skip", () => {
    const d = decideAutoVerify(
      { userTask: "edit", draftResponse: "writing" },
      { mediumSamplingRate: 0.5, rng: () => 0.9 },
    );
    expect(d.run).toBe(false);
  });
});

describe("shouldAutoVerify predicate", () => {
  it("matches decideAutoVerify.run", () => {
    expect(shouldAutoVerify(noop)).toBe(false);
    expect(
      shouldAutoVerify({
        userTask: "delete prod db",
        draftResponse: "ok",
      }),
    ).toBe(true);
  });
});

describe("explainDecision", () => {
  it("renders skipped when not running", () => {
    const d = decideAutoVerify(noop);
    expect(explainDecision(d)).toMatch(/skipped/);
  });

  it("renders mode + reasons when running", () => {
    const d = decideAutoVerify({
      userTask: "delete the user",
      draftResponse: "ok",
    });
    const e = explainDecision(d);
    expect(e).toMatch(/balanced/);
    expect(e).toMatch(/risk=high/);
  });
});
