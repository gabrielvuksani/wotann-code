export interface ParsedComputerAction {
  readonly action: string;
  readonly params: Record<string, string>;
}

export function parseComputerActionCommand(input: string): ParsedComputerAction | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  const [rawAction = "", ...rest] = trimmed.split(/\s+/);
  const action = rawAction.toLowerCase();
  const positional = rest.filter((part) => !part.includes("="));
  const named = Object.fromEntries(
    rest
      .filter((part) => part.includes("="))
      .map((part) => {
        const index = part.indexOf("=");
        return [part.slice(0, index), part.slice(index + 1)];
      }),
  );

  switch (action) {
    case "click":
    case "move":
    case "move-mouse":
      return {
        action: action === "move-mouse" ? "move" : action,
        params: {
          x: named["x"] ?? positional[0] ?? "",
          y: named["y"] ?? positional[1] ?? "",
          ...(named["button"] ? { button: named["button"] } : {}),
        },
      };
    case "mouse-down":
    case "mousedown":
      return {
        action: "mouse-down",
        params: {
          x: named["x"] ?? positional[0] ?? "",
          y: named["y"] ?? positional[1] ?? "",
          ...(named["button"] ? { button: named["button"] } : {}),
        },
      };
    case "mouse-up":
    case "mouseup":
      return {
        action: "mouse-up",
        params: {
          ...(named["x"] ?? positional[0] ? { x: named["x"] ?? positional[0] ?? "" } : {}),
          ...(named["y"] ?? positional[1] ? { y: named["y"] ?? positional[1] ?? "" } : {}),
          ...(named["button"] ? { button: named["button"] } : {}),
        },
      };
    case "doubleclick":
      return {
        action: "click",
        params: {
          x: named["x"] ?? positional[0] ?? "",
          y: named["y"] ?? positional[1] ?? "",
          clicks: "2",
        },
      };
    case "rightclick":
      return {
        action: "click",
        params: {
          x: named["x"] ?? positional[0] ?? "",
          y: named["y"] ?? positional[1] ?? "",
          button: "right",
        },
      };
    case "drag":
      return {
        action: "drag",
        params: {
          x: named["x"] ?? positional[0] ?? "",
          y: named["y"] ?? positional[1] ?? "",
          endX: named["endX"] ?? named["toX"] ?? positional[2] ?? "",
          endY: named["endY"] ?? named["toY"] ?? positional[3] ?? "",
        },
      };
    case "scroll":
      return {
        action: "scroll",
        params: {
          direction: named["direction"] ?? positional[0] ?? "down",
          amount: named["amount"] ?? positional[1] ?? "3",
        },
      };
    case "type":
      return { action: "type", params: { text: named["text"] ?? positional.join(" ") } };
    case "key":
    case "press":
      return { action: "key", params: { key: named["key"] ?? positional.join("+") } };
    case "open-url":
    case "url":
      return { action: "open-url", params: { url: named["url"] ?? positional[0] ?? "" } };
    case "open-app":
    case "app":
      return { action: "open-app", params: { app: named["app"] ?? positional.join(" ") } };
    case "open-path":
    case "path":
      return { action: "open-path", params: { path: named["path"] ?? positional.join(" ") } };
    case "screenshot":
      return { action: "screenshot", params: { ...(positional[0] ? { path: positional[0] } : {}) } };
    case "screen-size":
    case "size":
      return { action: "screen-size", params: {} };
    case "clipboard":
      return rest.length > 0
        ? { action: "set-clipboard", params: { text: named["text"] ?? positional.join(" ") } }
        : { action: "get-clipboard", params: {} };
    case "get-clipboard":
    case "pasteboard":
      return { action: "get-clipboard", params: {} };
    case "set-clipboard":
    case "copy":
      return { action: "set-clipboard", params: { text: named["text"] ?? positional.join(" ") } };
    case "get-active-window":
    case "active-window":
    case "window":
      return { action: "get-active-window", params: {} };
    default:
      return null;
  }
}
