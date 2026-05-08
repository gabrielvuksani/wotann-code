import { describe, expect, it } from "vitest";
import { listDesktopActions } from "../../src/computer-use/platform-bindings.js";
import { parseComputerActionCommand } from "../../src/ui/computer-action-parser.js";

const examples: Record<string, string> = {
  "open-url": "open-url https://example.com",
  "open-path": "open-path ~/Desktop",
  "open-app": "open-app Safari",
  click: "click 10 20",
  move: "move 10 20",
  "mouse-down": "mouse-down 10 20 button=left",
  "mouse-up": "mouse-up 10 20 button=left",
  drag: "drag 10 20 30 40",
  scroll: "scroll down 4",
  type: "type hello from WOTANN",
  key: "key command+c",
  "get-clipboard": "get-clipboard",
  "set-clipboard": "set-clipboard copied text",
  "get-active-window": "get-active-window",
  screenshot: "screenshot /tmp/wotann-screen.png",
  "screen-size": "screen-size",
};

describe("parseComputerActionCommand", () => {
  it("accepts every desktop action advertised by listDesktopActions", () => {
    for (const action of listDesktopActions()) {
      const example = examples[action];
      expect(example, `missing parser example for ${action}`).toBeDefined();
      const parsed = parseComputerActionCommand(example);
      expect(parsed, `parser rejected ${example}`).not.toBeNull();
      expect(parsed?.action, `parser mapped ${example} to unknown action`).toBe(action);
    }
  });

  it("keeps user-friendly aliases for common desktop actions", () => {
    expect(parseComputerActionCommand("clipboard")?.action).toBe("get-clipboard");
    expect(parseComputerActionCommand("clipboard hello")?.action).toBe("set-clipboard");
    expect(parseComputerActionCommand("active-window")?.action).toBe("get-active-window");
    expect(parseComputerActionCommand("move-mouse 1 2")?.action).toBe("move");
  });

  it("does not leak named key=value tokens into free-text parameters", () => {
    expect(parseComputerActionCommand("type delay=20 hello world")?.params).toEqual({
      text: "hello world",
    });
    expect(parseComputerActionCommand("key repeat=2 command+c")?.params).toEqual({
      key: "command+c",
    });
    expect(parseComputerActionCommand("open-app focus=true Safari")?.params).toEqual({
      app: "Safari",
    });
    expect(parseComputerActionCommand("open-path reveal=true ~/Desktop")?.params).toEqual({
      path: "~/Desktop",
    });
    expect(parseComputerActionCommand("set-clipboard sensitive=false copied text")?.params).toEqual({
      text: "copied text",
    });
  });
});
