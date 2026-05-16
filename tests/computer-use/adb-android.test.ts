/**
 * adb-android tests.
 *
 * Mocks node:child_process so we never actually invoke adb on the host.
 * Verifies:
 *   - constructor throws AdbNotInstalledError when adb is missing
 *   - listDevices parses canonical and edge-case adb output
 *   - tap/swipe/inputText/screenshot/shell build the correct argv
 *   - input validation rejects injection attempts (semicolons, newlines,
 *     metacharacters)
 *   - parseAdbDevicesOutput handles whitespace, headers, partial lines
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import * as util from "node:util";

// Hoisted mock state — captured argvs end up here so tests can assert
// against them after the await.
const capturedCalls: Array<{
  readonly file: string;
  readonly argv: readonly string[];
  readonly options: unknown;
}> = [];

// Programmable response per call. Default is empty stdout/stderr success.
let nextResponse: { stdout: string; stderr: string; error?: NodeJS.ErrnoException } = {
  stdout: "",
  stderr: "",
};

// commandExists relies on `execFileSync(whichBinary(), [cmd], ...)`. We
// toggle this flag to control whether adb is "present" for the constructor.
let adbPresent = true;

vi.mock("node:child_process", async () => {
  // Build a node-child-process-compatible mock. We also attach the
  // util.promisify.custom symbol so `promisify(execFile)` resolves to
  // {stdout, stderr} — matching Node's real shape. Without the custom
  // symbol, promisify only resolves with the first cb arg (stdout).
  type Cb = (err: NodeJS.ErrnoException | null, stdout: string, stderr: string) => void;
  const execFileCb = (
    file: string,
    argv: readonly string[],
    options: unknown,
    cb: Cb,
  ): void => {
    capturedCalls.push({ file, argv, options });
    if (nextResponse.error) {
      const err = nextResponse.error;
      Object.assign(err, { stdout: nextResponse.stdout, stderr: nextResponse.stderr });
      cb(err, nextResponse.stdout, nextResponse.stderr);
      return;
    }
    cb(null, nextResponse.stdout, nextResponse.stderr);
  };

  const promisified = (file: string, argv: readonly string[], options: unknown) =>
    new Promise((resolve, reject) => {
      execFileCb(file, argv, options, (err, stdout, stderr) => {
        if (err) {
          Object.assign(err, { stdout, stderr });
          reject(err);
        } else {
          resolve({ stdout, stderr });
        }
      });
    });

  Object.defineProperty(execFileCb, util.promisify.custom, {
    value: promisified,
  });

  return {
    execFile: execFileCb,
    execFileSync: (file: string, _argv: readonly string[]): Buffer => {
      if (!adbPresent) {
        const err = new Error("ENOENT") as NodeJS.ErrnoException;
        err.code = "ENOENT";
        throw err;
      }
      return Buffer.from(file);
    },
  };
});

// Import AFTER the mock is registered.
const adbModule = await import("../../src/computer-use/adb-android.js");
const {
  AdbAndroid,
  AdbNotInstalledError,
  AdbInputValidationError,
  parseAdbDevicesOutput,
  registerAdbAndroidBackend,
} = adbModule;

beforeEach(() => {
  capturedCalls.length = 0;
  nextResponse = { stdout: "", stderr: "" };
  adbPresent = true;
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("AdbAndroid — constructor", () => {
  it("throws AdbNotInstalledError when adb is missing", () => {
    adbPresent = false;
    expect(() => new AdbAndroid()).toThrow(AdbNotInstalledError);
  });

  it("constructs successfully when adb is present", () => {
    adbPresent = true;
    expect(() => new AdbAndroid()).not.toThrow();
  });

  it("registerAdbAndroidBackend returns null when adb missing (never throws)", () => {
    adbPresent = false;
    expect(registerAdbAndroidBackend()).toBeNull();
  });

  it("registerAdbAndroidBackend returns instance when adb present", () => {
    adbPresent = true;
    const inst = registerAdbAndroidBackend();
    expect(inst).toBeInstanceOf(AdbAndroid);
  });
});

describe("AdbAndroid — listDevices", () => {
  it("parses canonical adb devices output", async () => {
    nextResponse = {
      stdout: "List of devices attached\nemulator-5554\tdevice\nabcd1234\tunauthorized\n",
      stderr: "",
    };
    const adb = new AdbAndroid();
    const devs = await adb.listDevices();
    expect(devs).toHaveLength(2);
    expect(devs[0]).toEqual({ serial: "emulator-5554", state: "device" });
    expect(devs[1]).toEqual({ serial: "abcd1234", state: "unauthorized" });
  });

  it("invokes adb with argv = ['devices']", async () => {
    nextResponse = { stdout: "List of devices attached\n", stderr: "" };
    const adb = new AdbAndroid();
    await adb.listDevices();
    expect(capturedCalls).toHaveLength(1);
    expect(capturedCalls[0]?.argv).toEqual(["devices"]);
  });

  it("returns empty for an empty device list", async () => {
    nextResponse = { stdout: "List of devices attached\n", stderr: "" };
    const adb = new AdbAndroid();
    expect(await adb.listDevices()).toEqual([]);
  });
});

describe("AdbAndroid — tap", () => {
  it("builds the canonical argv shape", async () => {
    const adb = new AdbAndroid();
    await adb.tap("emulator-5554", 100, 200);
    expect(capturedCalls).toHaveLength(1);
    expect(capturedCalls[0]?.argv).toEqual([
      "-s",
      "emulator-5554",
      "shell",
      "input",
      "tap",
      "100",
      "200",
    ]);
  });

  it("rejects non-integer coordinates", async () => {
    const adb = new AdbAndroid();
    await expect(adb.tap("emulator-5554", 1.5, 2)).rejects.toThrow(AdbInputValidationError);
  });

  it("rejects negative coordinates", async () => {
    const adb = new AdbAndroid();
    await expect(adb.tap("emulator-5554", -1, 200)).rejects.toThrow(AdbInputValidationError);
  });

  it("rejects coordinates above max", async () => {
    const adb = new AdbAndroid();
    await expect(adb.tap("emulator-5554", 100, 99_999_999)).rejects.toThrow(AdbInputValidationError);
  });

  it("rejects invalid serial", async () => {
    const adb = new AdbAndroid();
    await expect(adb.tap("bad serial with spaces", 1, 1)).rejects.toThrow(AdbInputValidationError);
  });
});

describe("AdbAndroid — swipe", () => {
  it("builds the canonical argv shape without duration", async () => {
    const adb = new AdbAndroid();
    await adb.swipe("emulator-5554", 1, 2, 3, 4);
    expect(capturedCalls[0]?.argv).toEqual([
      "-s",
      "emulator-5554",
      "shell",
      "input",
      "swipe",
      "1",
      "2",
      "3",
      "4",
    ]);
  });

  it("appends duration when provided", async () => {
    const adb = new AdbAndroid();
    await adb.swipe("emulator-5554", 1, 2, 3, 4, 250);
    expect(capturedCalls[0]?.argv).toContain("250");
  });

  it("rejects negative duration", async () => {
    const adb = new AdbAndroid();
    await expect(adb.swipe("emulator-5554", 1, 2, 3, 4, -1)).rejects.toThrow(AdbInputValidationError);
  });
});

describe("AdbAndroid — inputText security", () => {
  it("accepts plain ascii text", async () => {
    const adb = new AdbAndroid();
    await adb.inputText("emulator-5554", "hello");
    expect(capturedCalls[0]?.argv).toEqual([
      "-s",
      "emulator-5554",
      "shell",
      "input",
      "text",
      "hello",
    ]);
  });

  it('rejects injection payload "hi; rm -rf /"', async () => {
    const adb = new AdbAndroid();
    await expect(adb.inputText("emulator-5554", "hi; rm -rf /")).rejects.toThrow(
      AdbInputValidationError,
    );
  });

  it("rejects newline in text", async () => {
    const adb = new AdbAndroid();
    await expect(adb.inputText("emulator-5554", "hello\nworld")).rejects.toThrow(
      AdbInputValidationError,
    );
  });

  it("rejects null byte", async () => {
    const adb = new AdbAndroid();
    await expect(adb.inputText("emulator-5554", "a\x00b")).rejects.toThrow(AdbInputValidationError);
  });

  it("rejects backtick", async () => {
    const adb = new AdbAndroid();
    await expect(adb.inputText("emulator-5554", "test`cmd`")).rejects.toThrow(AdbInputValidationError);
  });

  it("rejects $() command substitution", async () => {
    const adb = new AdbAndroid();
    await expect(adb.inputText("emulator-5554", "a$(b)")).rejects.toThrow(AdbInputValidationError);
  });

  it("rejects pipe character", async () => {
    const adb = new AdbAndroid();
    await expect(adb.inputText("emulator-5554", "a|b")).rejects.toThrow(AdbInputValidationError);
  });

  it("rejects empty text", async () => {
    const adb = new AdbAndroid();
    await expect(adb.inputText("emulator-5554", "")).rejects.toThrow(AdbInputValidationError);
  });
});

describe("AdbAndroid — screenshot", () => {
  it("issues screencap then pull", async () => {
    const adb = new AdbAndroid();
    await adb.screenshot("emulator-5554", "/tmp/out.png");
    // Three calls: screencap, pull, rm (best-effort cleanup)
    expect(capturedCalls.length).toBeGreaterThanOrEqual(2);
    expect(capturedCalls[0]?.argv).toEqual([
      "-s",
      "emulator-5554",
      "shell",
      "screencap",
      "-p",
      "/data/local/tmp/wotann-screenshot.png",
    ]);
    expect(capturedCalls[1]?.argv).toEqual([
      "-s",
      "emulator-5554",
      "pull",
      "/data/local/tmp/wotann-screenshot.png",
      "/tmp/out.png",
    ]);
  });

  it("rejects empty outPath", async () => {
    const adb = new AdbAndroid();
    await expect(adb.screenshot("emulator-5554", "")).rejects.toThrow(AdbInputValidationError);
  });
});

describe("AdbAndroid — shell escape hatch", () => {
  it("returns stdout/stderr/code=0 on success", async () => {
    nextResponse = { stdout: "ok\n", stderr: "" };
    const adb = new AdbAndroid();
    const r = await adb.shell("emulator-5554", "ls /system");
    expect(r.stdout).toBe("ok\n");
    expect(r.stderr).toBe("");
    expect(r.code).toBe(0);
  });

  it("returns non-zero code on error", async () => {
    const err = new Error("exit 1") as NodeJS.ErrnoException;
    err.code = 1 as unknown as string;
    nextResponse = { stdout: "", stderr: "bad command", error: err };
    const adb = new AdbAndroid();
    const r = await adb.shell("emulator-5554", "totally-unknown-cmd");
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("bad command");
  });

  it("rejects NUL byte in command", async () => {
    const adb = new AdbAndroid();
    await expect(adb.shell("emulator-5554", "ls\x00")).rejects.toThrow(AdbInputValidationError);
  });
});

describe("parseAdbDevicesOutput — direct tests", () => {
  it("skips header line", () => {
    expect(parseAdbDevicesOutput("List of devices attached\n")).toEqual([]);
  });

  it("handles empty string", () => {
    expect(parseAdbDevicesOutput("")).toEqual([]);
  });

  it("handles CRLF", () => {
    const out = parseAdbDevicesOutput("List of devices attached\r\nemulator-5554\tdevice\r\n");
    expect(out).toHaveLength(1);
    expect(out[0]?.serial).toBe("emulator-5554");
  });

  it("ignores daemon startup lines starting with *", () => {
    const out = parseAdbDevicesOutput(
      "* daemon not running; starting now\n* daemon started successfully\nList of devices attached\nemulator-5554\tdevice\n",
    );
    expect(out).toHaveLength(1);
  });

  it("skips lines with unknown state", () => {
    const out = parseAdbDevicesOutput(
      "List of devices attached\nemulator-5554\tdevice\nweird-state-line\tno-permissions\n",
    );
    expect(out).toHaveLength(1);
    expect(out[0]?.serial).toBe("emulator-5554");
  });

  it("returns frozen entries", () => {
    const out = parseAdbDevicesOutput("List of devices attached\nemulator-5554\tdevice\n");
    expect(Object.isFrozen(out[0])).toBe(true);
  });
});
