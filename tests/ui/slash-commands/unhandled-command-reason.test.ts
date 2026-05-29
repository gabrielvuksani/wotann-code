/**
 * Honest dispatch-failure messaging (Phase-1 C1). A slash command that has
 * no router handler must report WHY honestly: a recognized-but-unwired
 * advertised command ("known command ... not wired yet") is distinct from a
 * genuine typo ("Unknown command"). This guards against regressing the
 * misleading blanket "Unknown command" that made ~50 advertised commands
 * read as typos.
 */
import { describe, it, expect } from "vitest";
import {
  unhandledCommandReason,
  ADVERTISED_COMMAND_IDS,
} from "../../../src/ui/help-registry.js";

describe("unhandledCommandReason — honest dispatch failure", () => {
  it("tells the user an advertised-but-unwired command is coming, not a typo", () => {
    // /memory is advertised in the help registry but has no router handler.
    expect(ADVERTISED_COMMAND_IDS.has("/memory")).toBe(true);
    const reason = unhandledCommandReason("/memory");
    expect(reason).toContain("known command");
    expect(reason).not.toContain("Unknown command");
  });

  it("reports a genuine typo as Unknown command", () => {
    expect(ADVERTISED_COMMAND_IDS.has("/notarealcommand")).toBe(false);
    expect(unhandledCommandReason("/notarealcommand")).toContain("Unknown command");
  });

  it("advertises a non-trivial command catalog", () => {
    expect(ADVERTISED_COMMAND_IDS.size).toBeGreaterThan(50);
  });
});
