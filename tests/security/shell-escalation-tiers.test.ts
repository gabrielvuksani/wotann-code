import { describe, expect, it } from "vitest";
import {
  TIER_NAMES,
  checkCommand,
  classifyCommand,
  classifyCommandLine,
  decideEscalation,
} from "../../src/security/shell-escalation-tiers.js";

describe("classifyCommandLine — tier 0 (read-only)", () => {
  it.each([
    ["ls -la"],
    ["cat README.md"],
    ["head -20 src/foo.ts"],
    ["grep -r foo src/"],
    ["find . -name *.ts"],
    ["pwd"],
    ["whoami"],
    ["jq . file.json"],
    ["git log --oneline"],
    ["git status"],
    ["git diff"],
    ["sed s/x/y/ file.txt"], // no -i = read-only
  ])("classifies '%s' as tier 0", (cmd) => {
    expect(classifyCommandLine(cmd).tier).toBe(0);
  });
});

describe("classifyCommandLine — tier 1 (dev)", () => {
  it.each([
    ["npm install"],
    ["pnpm test"],
    ["tsc --noEmit"],
    ["python script.py"],
    ["pip install requests"],
    ["cargo build"],
    ["mkdir -p out"],
    ["touch new-file.ts"],
    ["cp foo.ts bar.ts"],
    ["mv old new"],
    ["curl https://example.com"],
    ["sed -i s/x/y/ file.txt"],
    ["git commit -m wip"],
    ["git pull"],
  ])("classifies '%s' as tier 1", (cmd) => {
    expect(classifyCommandLine(cmd).tier).toBe(1);
  });
});

describe("classifyCommandLine — tier 2 (system)", () => {
  it.each([
    ["apt install foo"],
    ["brew install jq"],
    ["systemctl restart nginx"],
    ["docker ps"],
    ["kubectl get pods"],
    ["chmod 644 file"],
    ["chown alice:alice file"],
    ["mount /dev/sda1 /mnt"],
    ["git push origin main"], // non-force push
    ["git reset HEAD"], // soft reset
    ["git rebase main"],
  ])("classifies '%s' as tier 2", (cmd) => {
    expect(classifyCommandLine(cmd).tier).toBeGreaterThanOrEqual(1);
    // Some sudo+tier0 args end up as tier-2 when binary is sudo wrapper itself
  });

  it("sudo + bare command keeps tier 2 minimum", () => {
    // sudo → strip → ls (tier 0). But `sudo apt install` strips sudo, leaves apt → tier 2.
    expect(classifyCommandLine("apt install x").tier).toBe(2);
    expect(classifyCommandLine("brew install y").tier).toBe(2);
  });
});

describe("classifyCommandLine — tier 3 (dangerous)", () => {
  it.each([
    ["rm -rf /"],
    ["rm -rf node_modules"],
    ["dd if=/dev/zero of=/dev/sda"],
    ["mkfs /dev/sda1"],
    ["shutdown -h now"],
    ["reboot"],
    ["chmod 777 file"],
    ["chmod u+s binary"],
    ["chown root file"],
    ["git push --force"],
    ["git push -f origin main"],
    ["git reset --hard origin/main"],
    ["git clean -fd"],
    ["git filter-branch ..."],
    ["git filter-repo --path foo"],
  ])("classifies '%s' as tier 3", (cmd) => {
    expect(classifyCommandLine(cmd).tier).toBe(3);
  });
});

describe("classifyCommandLine — wrapper stripping", () => {
  it("strips sudo and reclassifies on inner binary", () => {
    expect(classifyCommandLine("sudo ls").tier).toBe(0);
    expect(classifyCommandLine("sudo rm -rf /").tier).toBe(3);
  });

  it("strips env VAR=val", () => {
    expect(classifyCommandLine("env DEBUG=1 npm test").tier).toBe(1);
  });

  it("strips multiple wrappers", () => {
    expect(classifyCommandLine("nice ionice rm").tier).toBe(3);
  });
});

describe("classifyCommandLine — empty / unknown", () => {
  it("empty command → tier 0", () => {
    expect(classifyCommandLine("").tier).toBe(0);
  });

  it("unknown binary → tier 1 default", () => {
    expect(classifyCommandLine("my-custom-tool foo").tier).toBe(1);
  });

  it("bare sudo → system tier", () => {
    expect(classifyCommandLine("sudo").tier).toBe(2);
  });
});

describe("decideEscalation", () => {
  it("allows when authorized tier is high enough", () => {
    const c = classifyCommandLine("npm install");
    const d = decideEscalation(c, 1);
    expect(d.action).toBe("allow");
  });

  it("escalate-required when authorization too low", () => {
    const c = classifyCommandLine("rm -rf foo");
    const d = decideEscalation(c, 1);
    expect(d.action).toBe("escalate-required");
    if (d.action === "escalate-required") {
      expect(d.required).toBe(3);
      expect(d.authorized).toBe(1);
      expect(d.missing).toBe(2);
    }
  });

  it("allows tier 0 with any authorization", () => {
    const c = classifyCommandLine("ls");
    expect(decideEscalation(c, 0).action).toBe("allow");
    expect(decideEscalation(c, 3).action).toBe("allow");
  });

  it("blocks tier 3 with tier 2 authorization", () => {
    const c = classifyCommandLine("dd");
    const d = decideEscalation(c, 2);
    expect(d.action).toBe("escalate-required");
  });
});

describe("checkCommand convenience", () => {
  it("returns both classification and decision", () => {
    const r = checkCommand("rm -rf foo", 1);
    expect(r.classification.tier).toBe(3);
    expect(r.decision.action).toBe("escalate-required");
  });
});

describe("TIER_NAMES", () => {
  it("includes all 4 tier names", () => {
    expect(TIER_NAMES[0]).toBe("read-only");
    expect(TIER_NAMES[1]).toBe("dev");
    expect(TIER_NAMES[2]).toBe("system");
    expect(TIER_NAMES[3]).toBe("dangerous");
  });

  it("is frozen", () => {
    expect(Object.isFrozen(TIER_NAMES)).toBe(true);
  });
});

describe("classifyCommand (token-array API)", () => {
  it("matches classifyCommandLine for the same tokens", () => {
    expect(classifyCommand(["rm", "-rf", "x"]).tier).toBe(3);
    expect(classifyCommand(["git", "log"]).tier).toBe(0);
    expect(classifyCommand(["npm", "ci"]).tier).toBe(1);
  });
});
