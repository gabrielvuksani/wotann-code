/**
 * ui-tars-action-parser tests.
 *
 * Covers every action kind, malformed inputs, empty input, string-escape
 * handling, and numeric range guards.
 */
import { describe, it, expect } from "vitest";
import {
  parseUiTarsAction,
  UiTarsParseError,
} from "../../src/computer-use/ui-tars-action-parser.js";

describe("parseUiTarsAction — click family", () => {
  it("parses click(x, y)", () => {
    const a = parseUiTarsAction("click(100, 200)");
    expect(a).toEqual({ kind: "click", x: 100, y: 200 });
  });

  it("parses double_click(x, y)", () => {
    const a = parseUiTarsAction("double_click(50, 60)");
    expect(a).toEqual({ kind: "double_click", x: 50, y: 60 });
  });

  it("parses right_click(x, y)", () => {
    const a = parseUiTarsAction("right_click(0, 0)");
    expect(a).toEqual({ kind: "right_click", x: 0, y: 0 });
  });

  it("rejects click with wrong arity", () => {
    expect(() => parseUiTarsAction("click(100)")).toThrow(UiTarsParseError);
    expect(() => parseUiTarsAction("click(100, 200, 300)")).toThrow(UiTarsParseError);
  });

  it("rejects click with string args", () => {
    expect(() => parseUiTarsAction('click("100", "200")')).toThrow(UiTarsParseError);
  });

  it("rejects click with float args", () => {
    expect(() => parseUiTarsAction("click(100.5, 200)")).toThrow(UiTarsParseError);
  });
});

describe("parseUiTarsAction — type", () => {
  it("parses type with simple string", () => {
    const a = parseUiTarsAction('type("hello world")');
    expect(a).toEqual({ kind: "type", text: "hello world" });
  });

  it("parses type with escaped quotes", () => {
    const a = parseUiTarsAction('type("she said \\"hi\\"")');
    expect(a).toEqual({ kind: "type", text: 'she said "hi"' });
  });

  it("parses type with escaped newline", () => {
    const a = parseUiTarsAction('type("line1\\nline2")');
    expect(a).toEqual({ kind: "type", text: "line1\nline2" });
  });

  it("parses empty string", () => {
    const a = parseUiTarsAction('type("")');
    expect(a).toEqual({ kind: "type", text: "" });
  });

  it("rejects type with no quotes", () => {
    expect(() => parseUiTarsAction("type(hello)")).toThrow(UiTarsParseError);
  });

  it("rejects type with number arg", () => {
    expect(() => parseUiTarsAction("type(42)")).toThrow(UiTarsParseError);
  });

  it("rejects unterminated string", () => {
    expect(() => parseUiTarsAction('type("hello')).toThrow(UiTarsParseError);
  });
});

describe("parseUiTarsAction — scroll", () => {
  it('parses scroll("down", 5)', () => {
    const a = parseUiTarsAction('scroll("down", 5)');
    expect(a).toEqual({ kind: "scroll", direction: "down", amount: 5 });
  });

  it("parses all 4 directions", () => {
    for (const dir of ["up", "down", "left", "right"] as const) {
      const a = parseUiTarsAction(`scroll("${dir}", 1)`);
      expect(a).toEqual({ kind: "scroll", direction: dir, amount: 1 });
    }
  });

  it("rejects invalid direction", () => {
    expect(() => parseUiTarsAction('scroll("diagonal", 5)')).toThrow(UiTarsParseError);
  });

  it("rejects scroll with missing amount", () => {
    expect(() => parseUiTarsAction('scroll("down")')).toThrow(UiTarsParseError);
  });
});

describe("parseUiTarsAction — drag", () => {
  it("parses drag(x1, y1, x2, y2)", () => {
    const a = parseUiTarsAction("drag(10, 20, 30, 40)");
    expect(a).toEqual({ kind: "drag", x1: 10, y1: 20, x2: 30, y2: 40 });
  });

  it("rejects drag with wrong arity", () => {
    expect(() => parseUiTarsAction("drag(10, 20, 30)")).toThrow(UiTarsParseError);
  });
});

describe("parseUiTarsAction — key", () => {
  it("parses key(enter)", () => {
    const a = parseUiTarsAction('key("enter")');
    expect(a).toEqual({ kind: "key", key: "enter" });
  });

  it("parses all canonical keys", () => {
    for (const k of [
      "enter",
      "tab",
      "esc",
      "backspace",
      "delete",
      "up",
      "down",
      "left",
      "right",
      "space",
    ]) {
      const a = parseUiTarsAction(`key("${k}")`);
      expect(a).toEqual({ kind: "key", key: k });
    }
  });

  it("parses function keys F1..F12", () => {
    for (let i = 1; i <= 12; i++) {
      const a = parseUiTarsAction(`key("F${i}")`);
      expect(a).toEqual({ kind: "key", key: `F${i}` });
    }
  });

  it("rejects unknown key", () => {
    expect(() => parseUiTarsAction('key("xx-not-a-real-key")')).toThrow(UiTarsParseError);
  });

  it("rejects F13 (out of supported range)", () => {
    expect(() => parseUiTarsAction('key("F13")')).toThrow(UiTarsParseError);
  });
});

describe("parseUiTarsAction — wait", () => {
  it("parses wait(ms)", () => {
    const a = parseUiTarsAction("wait(500)");
    expect(a).toEqual({ kind: "wait", ms: 500 });
  });

  it("accepts wait(0)", () => {
    const a = parseUiTarsAction("wait(0)");
    expect(a).toEqual({ kind: "wait", ms: 0 });
  });

  it("rejects negative wait", () => {
    expect(() => parseUiTarsAction("wait(-100)")).toThrow(UiTarsParseError);
  });
});

describe("parseUiTarsAction — screenshot", () => {
  it("parses screenshot()", () => {
    const a = parseUiTarsAction("screenshot()");
    expect(a).toEqual({ kind: "screenshot" });
  });

  it("rejects screenshot with args", () => {
    expect(() => parseUiTarsAction("screenshot(1)")).toThrow(UiTarsParseError);
  });
});

describe("parseUiTarsAction — malformed input", () => {
  it("rejects empty string", () => {
    expect(() => parseUiTarsAction("")).toThrow(UiTarsParseError);
  });

  it("rejects whitespace-only", () => {
    expect(() => parseUiTarsAction("   ")).toThrow(UiTarsParseError);
  });

  it("rejects missing parens", () => {
    expect(() => parseUiTarsAction("click 100 200")).toThrow(UiTarsParseError);
  });

  it("rejects missing closing paren", () => {
    expect(() => parseUiTarsAction("click(100, 200")).toThrow(UiTarsParseError);
  });

  it("rejects unknown action kind", () => {
    expect(() => parseUiTarsAction("teleport(100, 200)")).toThrow(UiTarsParseError);
  });

  it("rejects non-string input", () => {
    expect(() => parseUiTarsAction(null as unknown as string)).toThrow(UiTarsParseError);
    expect(() => parseUiTarsAction(123 as unknown as string)).toThrow(UiTarsParseError);
  });

  it("rejects trailing comma", () => {
    expect(() => parseUiTarsAction("click(100, 200,)")).toThrow(UiTarsParseError);
  });
});

describe("parseUiTarsAction — numeric overflow guards", () => {
  it("accepts coordinate at MAX boundary", () => {
    const a = parseUiTarsAction("click(100000, 0)");
    expect(a).toEqual({ kind: "click", x: 100000, y: 0 });
  });

  it("rejects coordinate above MAX", () => {
    expect(() => parseUiTarsAction("click(100001, 0)")).toThrow(UiTarsParseError);
  });

  it("rejects coordinate below -MAX", () => {
    expect(() => parseUiTarsAction("click(-100001, 0)")).toThrow(UiTarsParseError);
  });
});

describe("parseUiTarsAction — whitespace tolerance", () => {
  it("allows extra spaces around commas", () => {
    const a = parseUiTarsAction("click(  100 ,    200  )");
    expect(a).toEqual({ kind: "click", x: 100, y: 200 });
  });

  it("allows leading/trailing whitespace around the whole expression", () => {
    const a = parseUiTarsAction("  click(1, 2)  ");
    expect(a).toEqual({ kind: "click", x: 1, y: 2 });
  });
});

describe("parseUiTarsAction — output invariants", () => {
  it("returns frozen objects", () => {
    const a = parseUiTarsAction("click(1, 2)");
    expect(Object.isFrozen(a)).toBe(true);
  });

  it("the kind field is the discriminator", () => {
    const a = parseUiTarsAction("click(1, 2)");
    expect(a.kind).toBe("click");
  });
});
