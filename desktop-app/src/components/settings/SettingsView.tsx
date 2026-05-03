/**
 * Full settings panels: Providers, Theme, Shortcuts, Security.
 */

import { useState, useEffect, useCallback } from "react";
import { useStore } from "../../store";
import { getChannelsStatus, stopEngine, startEngine, initializeFromEngine, runDoctor, triggerDream } from "../../store/engine";
import { commands, type CompanionDeviceInfo, type CompanionPairingInfo } from "../../hooks/useTauriCommand";
import { ProviderConfig } from "./ProviderConfig";
import { ShortcutEditor } from "./ShortcutEditor";
// V9 Wave 2-M (R-05) — surface the SettingsAdvancedSection sub-panel.
// The sub-panel hosts the PatronSummoningButton, which is the canonical
// `wotann:open-patron` emitter (consumed by App.tsx). Was an orphan
// component until this wire — see SettingsAdvancedSection.tsx header.
import { SettingsAdvancedSection } from "./SettingsAdvancedSection";
import { WORKSPACE_PRESETS } from "../../lib/workspace-presets";
import type { WorkspacePreset } from "../../types";
import { ConnectorsGUI } from "../connectors/ConnectorsGUI";
import { MCPServersPanel } from "./MCPServersPanel";
import { PluginManager } from "../plugins/PluginManager";
import { ExecApprovals } from "../security/ExecApprovals";
import { QRCodeSVG } from "qrcode.react";
import { RemoteControlView } from "../companion/RemoteControlView";
import { WotannThemePicker } from "../wotann/WotannThemePicker";
import { ValknutSpinner } from "../wotann/ValknutSpinner";
import styles from "./SettingsView.module.css";

interface SettingsSection {
  readonly id: string;
  readonly label: string;
  readonly group: "core" | "appearance" | "integrations" | "system";
}

// SECTIONS reorganized into semantic groups so the sidebar uses a
// visual hierarchy (group label + items) instead of one flat list of
// 18 items — easier to scan, harder to lose track of where you are.
const SECTIONS: readonly SettingsSection[] = [
  { id: "general", label: "General", group: "core" },
  { id: "providers", label: "Providers", group: "core" },
  { id: "memory", label: "Memory", group: "core" },
  { id: "voice", label: "Voice", group: "core" },

  { id: "appearance", label: "Appearance", group: "appearance" },
  { id: "shortcuts", label: "Keyboard Shortcuts", group: "appearance" },
  { id: "notifications", label: "Notifications", group: "appearance" },

  { id: "connectors", label: "Connectors", group: "integrations" },
  { id: "mcp", label: "MCP Servers", group: "integrations" },
  { id: "plugins", label: "Plugins", group: "integrations" },
  { id: "channels", label: "Channels", group: "integrations" },
  { id: "filesharing", label: "File Sharing", group: "integrations" },
  { id: "devices", label: "Linked Devices", group: "integrations" },

  { id: "security", label: "Security & Guards", group: "system" },
  { id: "hooks", label: "Hooks", group: "system" },
  { id: "knowledge", label: "Knowledge & Learning", group: "system" },
  { id: "automations", label: "Automations", group: "system" },
  { id: "advanced", label: "Advanced", group: "system" },
];

const GROUP_LABELS: Readonly<Record<SettingsSection["group"], string>> = {
  core: "Core",
  appearance: "Appearance",
  integrations: "Integrations",
  system: "System",
};

interface SectionDescriptor {
  readonly title: string;
  readonly subtitle: string;
}

// Subtitle/help copy lifted into a single map so every page header
// shares the same shape (h1 + muted description). Cross-page
// consistency #1.
const SECTION_DESCRIPTORS: Readonly<Record<string, SectionDescriptor>> = {
  general: { title: "General", subtitle: "Workspace preset and core behavior toggles." },
  providers: { title: "Providers", subtitle: "Configure language model providers and credentials." },
  memory: { title: "Memory", subtitle: "Persistent memory, dream cycles, and learning controls." },
  voice: { title: "Voice", subtitle: "Push-to-talk and text-to-speech preferences." },
  appearance: { title: "Appearance", subtitle: "Theme, accent color, and typography." },
  shortcuts: { title: "Keyboard Shortcuts", subtitle: "Customize global, app, and editor key bindings." },
  notifications: { title: "Notifications", subtitle: "Desktop alerts, sounds, and budget warnings." },
  connectors: { title: "Connectors", subtitle: "Third-party data sources WOTANN can read from." },
  mcp: { title: "MCP Servers", subtitle: "Model Context Protocol servers configured in wotann.yaml." },
  plugins: { title: "Plugins", subtitle: "First-party and community plugins." },
  channels: { title: "Channels", subtitle: "Messaging adapters — Telegram, Discord, Slack, and more." },
  filesharing: { title: "File Sharing", subtitle: "LocalSend peer-to-peer transfers on your network." },
  devices: { title: "Linked Devices", subtitle: "Pair phones and tablets to control WOTANN remotely." },
  security: { title: "Security & Guards", subtitle: "Command guards and approval rules." },
  hooks: { title: "Hooks", subtitle: "Tool-call interceptors that run before, during, and after actions." },
  knowledge: { title: "Knowledge & Learning", subtitle: "Pattern extraction, dream cycles, and context intelligence." },
  automations: { title: "Automations", subtitle: "Event-driven agents triggered by cron, GitHub, or files." },
  advanced: { title: "Advanced", subtitle: "Engine controls, diagnostics, and danger zone." },
};

export function SettingsView() {
  const [activeSection, setActiveSection] = useState("general");
  const settings = useStore((s) => s.settings);
  const updateSetting = useStore((s) => s.updateSetting);
  const setView = useStore((s) => s.setView);
  const setWorkspacePreset = useStore((s) => s.setWorkspacePreset);

  // Group sections so the sidebar renders with semantic dividers —
  // pulled out into a memo-free derived list because SECTIONS is a
  // module-level const.
  const groupedSections = (() => {
    const groups: Array<{ key: SettingsSection["group"]; items: SettingsSection[] }> = [];
    for (const section of SECTIONS) {
      const last = groups[groups.length - 1];
      if (last && last.key === section.group) {
        last.items.push(section);
      } else {
        groups.push({ key: section.group, items: [section] });
      }
    }
    return groups;
  })();

  const descriptor = SECTION_DESCRIPTORS[activeSection] ?? {
    title: "Settings",
    subtitle: "",
  };

  return (
    <div className={styles.shell} data-wotann-view="settings">
      {/* Settings sidebar */}
      <nav className={styles.sidebar} aria-label="Settings sections">
        <button
          type="button"
          onClick={() => setView("chat")}
          className={`${styles.backLink} btn-press`}
          aria-label="Back to Chat"
        >
          <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path
              d="M10 12L6 8l4-4"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          Back to Chat
        </button>
        {groupedSections.map((group) => (
          <div key={group.key} role="group" aria-labelledby={`settings-group-${group.key}`}>
            <span id={`settings-group-${group.key}`} className={styles.navGroupLabel}>
              {GROUP_LABELS[group.key]}
            </span>
            {group.items.map((section) => (
              <button
                key={section.id}
                type="button"
                onClick={() => setActiveSection(section.id)}
                className={styles.navItem}
                data-active={activeSection === section.id ? "true" : "false"}
                aria-current={activeSection === section.id ? "page" : undefined}
              >
                {section.label}
              </button>
            ))}
          </div>
        ))}
      </nav>

      {/* Settings content */}
      <div className={styles.content} data-wotann-section={activeSection}>
        <div className={styles.contentInner}>
          <header className={styles.pageHeader}>
            <h2 className={styles.pageTitle}>{descriptor.title}</h2>
            {descriptor.subtitle && (
              <p className={styles.pageSubtitle}>{descriptor.subtitle}</p>
            )}
          </header>

          {activeSection === "general" && (
            <>
              <section className={styles.section} aria-labelledby="settings-workspace-preset">
                <header className={styles.sectionHeader}>
                  <h3 id="settings-workspace-preset" className={styles.sectionTitle}>
                    Workspace Preset
                  </h3>
                  <p className={styles.sectionDescription}>
                    Reorders quick actions and sidebar emphasis for your role. All features remain accessible.
                  </p>
                </header>
                <div
                  className={styles.sectionBody}
                  style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: "var(--space-3)" }}
                >
                  {(Object.entries(WORKSPACE_PRESETS) as readonly [WorkspacePreset, typeof WORKSPACE_PRESETS[WorkspacePreset]][]).map(
                    ([key, preset]) => {
                      const isSelected = settings.workspacePreset === key;
                      return (
                        <button
                          key={key}
                          type="button"
                          onClick={() => setWorkspacePreset(key)}
                          className={`${styles.card} btn-press`}
                          style={{
                            textAlign: "left",
                            cursor: "pointer",
                            background: isSelected ? "var(--surface-2)" : "var(--surface-1)",
                            borderColor: isSelected ? "var(--accent)" : "var(--border-subtle)",
                            boxShadow: isSelected
                              ? "0 0 0 1px var(--accent), 0 0 0 4px rgba(var(--accent-rgb, 10, 132, 255), 0.12)"
                              : "none",
                          }}
                          aria-pressed={isSelected}
                          aria-label={`${preset.label} workspace preset: ${preset.description}`}
                        >
                          <div
                            style={{
                              fontSize: "var(--font-size-sm)",
                              fontWeight: 600,
                              color: "var(--color-text-primary)",
                              marginBottom: 2,
                            }}
                          >
                            {preset.label}
                          </div>
                          <div
                            style={{
                              fontSize: "var(--font-size-xs)",
                              color: "var(--color-text-muted)",
                              lineHeight: 1.5,
                            }}
                          >
                            {preset.description}
                          </div>
                        </button>
                      );
                    },
                  )}
                </div>
              </section>

              <section className={styles.section} aria-labelledby="settings-general-behavior">
                <header className={styles.sectionHeader}>
                  <h3 id="settings-general-behavior" className={styles.sectionTitle}>
                    Behavior
                  </h3>
                  <p className={styles.sectionDescription}>
                    How WOTANN handles prompts, verification, and provider selection.
                  </p>
                </header>
                <div className={styles.sectionBody}>
                  <SettingRow label="Auto-enhance prompts" description="Automatically improve vague prompts before sending">
                    <Toggle checked={settings.autoEnhance} onChange={(v) => updateSetting("autoEnhance", v)} />
                  </SettingRow>
                  <SettingRow label="Auto-verify changes" description="Run typecheck and tests after each code change">
                    <Toggle checked={settings.autoVerify} onChange={(v) => updateSetting("autoVerify", v)} />
                  </SettingRow>
                  <SettingRow label="Auto-select provider" description="Let WOTANN pick the best model for each task">
                    <Toggle checked={settings.autoSelectProvider} onChange={(v) => updateSetting("autoSelectProvider", v)} />
                  </SettingRow>
                  <SettingRow label="Launch at login" description="Start WOTANN Engine when you log in">
                    <Toggle checked={settings.launchAtLogin} onChange={(v) => updateSetting("launchAtLogin", v)} />
                  </SettingRow>
                  <SettingRow label="Monthly budget limit" description="Set a spending cap (leave empty for unlimited)">
                    <div className="flex items-center gap-2">
                      <span style={{ fontSize: "var(--font-size-sm)", color: "var(--color-text-secondary)" }}>$</span>
                      <input
                        type="number"
                        value={settings.budgetLimit ?? ""}
                        onChange={(e) => updateSetting("budgetLimit", e.target.value ? Number(e.target.value) : null)}
                        className={styles.input}
                        style={{ width: 96 }}
                        placeholder="50"
                        aria-label="Monthly budget limit in dollars"
                      />
                    </div>
                  </SettingRow>
                </div>
              </section>
            </>
          )}

          {activeSection === "providers" && <ProviderConfig />}

          {activeSection === "appearance" && (
            <>
              <section className={styles.section} aria-labelledby="settings-theme">
                <header className={styles.sectionHeader}>
                  <h3 id="settings-theme" className={styles.sectionTitle}>
                    Theme
                  </h3>
                  <p className={styles.sectionDescription}>
                    Base theme and Norse-themed signature palette.
                  </p>
                </header>
                <div className={styles.sectionBody}>
                  <SettingRow label="Theme" description="Choose your preferred theme">
                    <select
                      value={settings.theme}
                      onChange={(e) => updateSetting("theme", e.target.value as "dark" | "midnight" | "true-black" | "light" | "system")}
                      className={styles.select}
                      style={{ width: 180 }}
                    >
                      <option value="dark">WOTANN Dark</option>
                      <option value="midnight">Midnight</option>
                      <option value="true-black">True Black</option>
                      <option value="light">WOTANN Light</option>
                      <option value="system">System</option>
                    </select>
                  </SettingRow>
                  <SettingRow
                    label="Signature palette"
                    description="WOTANN's Norse-themed overlay — sits on top of the base theme"
                  >
                    <WotannThemePicker />
                  </SettingRow>
                  <SettingRow label="Accent color" description="Primary color used across the interface">
                    <div className="flex items-center gap-2">
                      {(["violet", "blue", "emerald", "amber", "rose", "cyan"] as const).map((color) => {
                        // Accent picker swatches are user-selectable distinct colors —
                        // each is the identity of a choice, not a theme token. Pre-2026-04-29
                        // "violet" was wired to #0A84FF (Apple systemBlue) — fixed to a real
                        // violet so the label matches the swatch.
                        const colorMap: Record<string, string> = {
                          violet: "#7c3aed",
                          blue: "#3b82f6",
                          emerald: "#10b981",
                          amber: "#f59e0b",
                          rose: "#f43f5e",
                          cyan: "#06b6d4",
                        };
                        const isSelected = settings.accentColor === color;
                        return (
                          <button
                            key={color}
                            type="button"
                            onClick={() => updateSetting("accentColor", color)}
                            className="focus-ring"
                            style={{
                              width: 22,
                              height: 22,
                              borderRadius: "50%",
                              padding: 0,
                              background: colorMap[color],
                              border: "none",
                              outline: isSelected ? `2px solid ${colorMap[color]}` : "none",
                              outlineOffset: 2,
                              cursor: "pointer",
                              transition: "transform 200ms var(--wotann-ease-productive)",
                              transform: isSelected ? "scale(1.15)" : "scale(1)",
                            }}
                            aria-label={`${color} accent color`}
                            aria-pressed={isSelected}
                          />
                        );
                      })}
                    </div>
                  </SettingRow>
                </div>
              </section>

              <section className={styles.section} aria-labelledby="settings-typography">
                <header className={styles.sectionHeader}>
                  <h3 id="settings-typography" className={styles.sectionTitle}>
                    Typography
                  </h3>
                  <p className={styles.sectionDescription}>
                    Editor and code-block typeface settings.
                  </p>
                </header>
                <div className={styles.sectionBody}>
                  <SettingRow label="Font size" description="Editor and chat font size">
                    <select
                      value={settings.fontSize}
                      onChange={(e) => updateSetting("fontSize", Number(e.target.value))}
                      className={styles.select}
                      style={{ width: 120 }}
                    >
                      {[12, 13, 14, 15, 16].map((size) => (
                        <option key={size} value={size}>{size}px</option>
                      ))}
                    </select>
                  </SettingRow>
                  <SettingRow label="Code font" description="Font for code blocks and editor">
                    <select
                      value={settings.codeFont}
                      onChange={(e) => updateSetting("codeFont", e.target.value)}
                      className={styles.select}
                      style={{ width: 180 }}
                    >
                      {["JetBrains Mono", "Fira Code", "Cascadia Code", "SF Mono"].map((font) => (
                        <option key={font} value={font}>{font}</option>
                      ))}
                    </select>
                  </SettingRow>
                </div>
              </section>
            </>
          )}

          {activeSection === "shortcuts" && <ShortcutEditor />}

          {activeSection === "notifications" && (
            <section className={styles.section}>
              <div className={styles.sectionBody}>
                <SettingRow label="Enable notifications" description="Show macOS notifications for completed tasks">
                  <Toggle checked={settings.notificationsEnabled} onChange={(v) => updateSetting("notificationsEnabled", v)} />
                </SettingRow>
                <SettingRow label="Sound alerts" description="Play sound when a task finishes">
                  <Toggle checked={settings.soundAlerts} onChange={(v) => updateSetting("soundAlerts", v)} />
                </SettingRow>
                <SettingRow label="Budget alerts" description="Notify when approaching budget limit">
                  <Toggle checked={settings.budgetAlerts} onChange={(v) => updateSetting("budgetAlerts", v)} />
                </SettingRow>
              </div>
            </section>
          )}

          {activeSection === "security" && (
            <>
              <section className={styles.section} aria-labelledby="settings-guards">
                <header className={styles.sectionHeader}>
                  <h3 id="settings-guards" className={styles.sectionTitle}>
                    Command Guards
                  </h3>
                  <p className={styles.sectionDescription}>
                    Defense-in-depth interceptors for risky commands.
                  </p>
                </header>
                <div className={styles.sectionBody}>
                  <SettingRow label="Dangerous command guard" description="Warn before rm -rf, git reset --hard, DROP TABLE">
                    <Toggle checked={settings.dangerousCommandGuard} onChange={(v) => updateSetting("dangerousCommandGuard", v)} />
                  </SettingRow>
                  <SettingRow label="Block --no-verify" description="Prevent skipping git hooks">
                    <Toggle checked={settings.blockNoVerify} onChange={(v) => updateSetting("blockNoVerify", v)} />
                  </SettingRow>
                  <SettingRow label="Config protection" description="Block modification of linter/formatter configs">
                    <Toggle checked={settings.configProtection} onChange={(v) => updateSetting("configProtection", v)} />
                  </SettingRow>
                  <SettingRow label="Loop detection" description="Warn at 3, block at 5 identical consecutive calls">
                    <Toggle checked={settings.loopDetection} onChange={(v) => updateSetting("loopDetection", v)} />
                  </SettingRow>
                </div>
              </section>

              <section className={styles.section} aria-labelledby="settings-approvals">
                <header className={styles.sectionHeader}>
                  <h3 id="settings-approvals" className={styles.sectionTitle}>
                    Command Approval Rules
                  </h3>
                  <p className={styles.sectionDescription}>
                    Per-command approval policies.
                  </p>
                </header>
                <div className={styles.sectionBody}>
                  <ExecApprovals />
                </div>
              </section>
            </>
          )}

          {activeSection === "devices" && <DevicesSection />}

          {activeSection === "voice" && (
            <section className={styles.section}>
              <div className={styles.sectionBody}>
                <SettingRow label="Voice input" description="Enable push-to-talk microphone input">
                  <Toggle checked={settings.voiceInput} onChange={(v) => updateSetting("voiceInput", v)} />
                </SettingRow>
                <SettingRow label="Voice output" description="Enable text-to-speech for responses">
                  <Toggle checked={settings.voiceOutput} onChange={(v) => updateSetting("voiceOutput", v)} />
                </SettingRow>
              </div>
            </section>
          )}

          {activeSection === "memory" && (
            <>
              <section className={styles.section}>
                <div className={styles.sectionBody}>
                  <SettingRow label="Persistent memory" description="Store decisions, bugs, and patterns across sessions">
                    <Toggle checked={settings.persistentMemory} onChange={(v) => updateSetting("persistentMemory", v)} />
                  </SettingRow>
                  <SettingRow label="Auto-save discoveries" description="Automatically save root causes and fixes to memory">
                    <Toggle checked={settings.autoSaveDiscoveries} onChange={(v) => updateSetting("autoSaveDiscoveries", v)} />
                  </SettingRow>
                </div>
              </section>

              <section className={styles.section} aria-labelledby="settings-memory-actions">
                <header className={styles.sectionHeader}>
                  <h3 id="settings-memory-actions" className={styles.sectionTitle}>
                    Memory Database
                  </h3>
                  <p className={styles.sectionDescription}>
                    Lifecycle controls for the local memory store.
                  </p>
                </header>
                <div className={styles.actionRow}>
                  <button
                    type="button"
                    className="btn-secondary"
                    style={{ fontSize: "var(--font-size-xs)", padding: "6px var(--space-md)" }}
                    onClick={async () => {
                      try {
                        const { commands } = await import("../../hooks/useTauriCommand");
                        await commands.clearMemory();
                        // eslint-disable-next-line @typescript-eslint/no-explicit-any
                        (window as any).__wotannToast?.({ type: "success", title: "Memory cleared", message: "All memory entries have been removed" });
                      } catch (e) {
                        // eslint-disable-next-line @typescript-eslint/no-explicit-any
                        (window as any).__wotannToast?.({ type: "error", title: "Failed", message: String(e) });
                      }
                    }}
                  >
                    Clear Memory Database
                  </button>
                </div>
              </section>
            </>
          )}

          {activeSection === "connectors" && <ConnectorsGUI />}

          {activeSection === "mcp" && <MCPServersPanel />}

          {activeSection === "plugins" && <PluginManager />}

          {activeSection === "channels" && <ChannelsSection />}

          {activeSection === "knowledge" && <KnowledgeLearningSection />}

          {activeSection === "filesharing" && <FileSharingSection />}

          {activeSection === "automations" && <AutomationsSection />}

          {/* Round 9 — Hooks profile management. Daemon RPCs hooks.list +
              hooks.setProfile previously had ZERO Desktop UI consumers. */}
          {activeSection === "hooks" && <HooksSection />}

          {activeSection === "advanced" && (
            <>
              <AdvancedSection />
              {/* V9 Wave 2-M — Choose-Patron entry point. The sub-panel is
                  self-contained (header + helper + button) so the rest of
                  the Advanced section stays untouched. */}
              <SettingsAdvancedSection />
            </>
          )}
        </div>
      </div>
    </div>
  );
}

// ── Shared Components ────────────────────────────────────

// ── HooksSection (Round 9) ────────────────────────────────────
//
// Daemon RPCs `hooks.list` + `hooks.setProfile` previously had ZERO
// Desktop UI consumers — users could only switch hook profiles by
// editing daemon config files or restarting with env vars. This
// section surfaces:
//   1. The active profile (minimal / standard / strict) with quick-
//      switch buttons.
//   2. The currently registered hooks (event + builtin/external
//      origin + enabled state) so users know what guards are live.
//
// Profile semantics live in the daemon (src/hooks/profiles.ts):
//   - minimal:  only ContextEnricher + DangerousAction
//   - standard: above + autoCommitGuard + projectChecks
//   - strict:   above + writeProtect + agentlessApprovalGate
type HookEntry = {
  readonly id: string;
  readonly event: string;
  readonly enabled: boolean;
  readonly builtin: boolean;
  readonly description?: string;
};

function HooksSection() {
  const [hooks, setHooks] = useState<readonly HookEntry[]>([]);
  const [profile, setProfile] = useState<string>("standard");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await commands.hooksList();
      setHooks(res.hooks);
      setProfile(res.profile);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const switchProfile = useCallback(
    async (next: "minimal" | "standard" | "strict") => {
      if (busy || next === profile) return;
      setBusy(true);
      setError(null);
      try {
        const res = await commands.hooksSetProfile(next);
        setProfile(res.profile);
        // Reload so the hook list reflects the new active set.
        await load();
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    },
    [busy, profile, load],
  );

  return (
    <>
      <section className={styles.section} aria-labelledby="hooks-profile">
        <header className={styles.sectionHeader}>
          <h3 id="hooks-profile" className={styles.sectionTitle}>
            Hook Profile
          </h3>
          <p className={styles.sectionDescription}>
            Hooks are guards that run on tool calls, prompt submission, and tool results. Pick how
            aggressively WOTANN intercepts — minimal trusts you most, strict adds write-protection
            and approval gates for risky tools.
          </p>
        </header>
        {error && (
          <div role="alert" className={styles.banner} data-tone="error">
            {error}
          </div>
        )}
        <div className={styles.actionRow} role="radiogroup" aria-label="Hook profile">
          {(["minimal", "standard", "strict"] as const).map((p) => (
            <button
              key={p}
              type="button"
              role="radio"
              aria-checked={profile === p}
              onClick={() => void switchProfile(p)}
              disabled={busy || loading}
              className="btn-press"
              style={{
                padding: "7px var(--space-md)",
                borderRadius: "var(--radius-md)",
                fontSize: "var(--font-size-sm)",
                fontWeight: profile === p ? 600 : 500,
                background: profile === p ? "rgba(var(--accent-rgb, 10, 132, 255), 0.12)" : "var(--surface-2)",
                border: `1px solid ${profile === p ? "var(--accent)" : "var(--border-subtle)"}`,
                color: profile === p ? "var(--accent)" : "var(--color-text-secondary)",
                cursor: busy || loading ? "wait" : "pointer",
                opacity: busy || loading ? 0.7 : 1,
                display: "inline-flex",
                alignItems: "center",
                gap: "var(--space-2)",
                transition: "background 200ms var(--wotann-ease-productive), color 200ms var(--wotann-ease-productive)",
              }}
            >
              {p.charAt(0).toUpperCase() + p.slice(1)}
              {profile === p && (
                <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <path d="M3 8.5l3 3 7-7" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              )}
            </button>
          ))}
        </div>
      </section>

      <section className={styles.section} aria-labelledby="hooks-active">
        <header className={styles.sectionHeader}>
          <h3 id="hooks-active" className={styles.sectionTitle}>
            Active Hooks{hooks.length > 0 ? ` (${hooks.length})` : ""}
          </h3>
          <p className={styles.sectionDescription}>
            Hooks registered with the daemon for the current profile.
          </p>
        </header>
        {loading ? (
          <p style={{ fontSize: "var(--font-size-sm)", color: "var(--color-text-muted)" }}>
            Loading hooks…
          </p>
        ) : hooks.length === 0 ? (
          <div className={styles.empty}>
            <div className={styles.emptyIcon} aria-hidden="true">
              <svg width="20" height="20" viewBox="0 0 16 16" fill="none">
                <path d="M3 5l5 5 5-5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                <circle cx="8" cy="3" r="1.5" stroke="currentColor" strokeWidth="1.5" />
              </svg>
            </div>
            <p className={styles.emptyTitle}>No hooks registered</p>
            <p className={styles.emptyDescription}>The daemon may be disconnected. Check the engine status in Advanced.</p>
          </div>
        ) : (
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 2,
              maxHeight: 360,
              overflowY: "auto",
              padding: "var(--space-2)",
              border: "1px solid var(--border-subtle)",
              borderRadius: "var(--radius-md)",
              background: "var(--surface-1)",
            }}
          >
            {hooks.map((hook) => (
              <div
                key={`${hook.event}:${hook.id}`}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "var(--space-3)",
                  padding: "6px var(--space-3)",
                  borderRadius: "var(--radius-sm)",
                  background: hook.enabled ? "transparent" : "var(--surface-2)",
                  opacity: hook.enabled ? 1 : 0.6,
                }}
              >
                <span
                  className={styles.statusDot}
                  style={{
                    background: hook.enabled ? "var(--green)" : "var(--color-text-dim)",
                    boxShadow: hook.enabled
                      ? `0 0 6px rgba(var(--green-rgb, 74, 222, 128), 0.5)`
                      : "none",
                  }}
                  aria-label={hook.enabled ? "Active" : "Disabled"}
                />
                <span
                  style={{
                    fontSize: "var(--font-size-xs)",
                    fontFamily: "var(--font-mono)",
                    color: "var(--color-text-primary)",
                    flexShrink: 0,
                    minWidth: 160,
                  }}
                >
                  {hook.id}
                </span>
                <span
                  style={{
                    fontSize: "var(--font-size-2xs)",
                    color: "var(--color-text-muted)",
                    fontFamily: "var(--font-mono)",
                  }}
                >
                  {hook.event}
                </span>
                {hook.builtin && (
                  <span
                    style={{
                      fontSize: "var(--font-size-2xs)",
                      padding: "1px 6px",
                      borderRadius: "var(--radius-xs)",
                      background: "rgba(var(--accent-rgb, 10, 132, 255), 0.10)",
                      color: "var(--accent)",
                      fontWeight: 600,
                      letterSpacing: 0.04,
                    }}
                  >
                    builtin
                  </span>
                )}
                {hook.description && (
                  <span
                    style={{
                      fontSize: "var(--font-size-2xs)",
                      color: "var(--color-text-dim)",
                      marginLeft: "auto",
                      whiteSpace: "nowrap",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      maxWidth: 280,
                    }}
                    title={hook.description}
                  >
                    {hook.description}
                  </span>
                )}
              </div>
            ))}
          </div>
        )}
      </section>
    </>
  );
}

function SettingRow({
  label,
  description,
  children,
}: {
  readonly label: string;
  readonly description: string;
  readonly children: React.ReactNode;
}) {
  return (
    <div className={styles.row}>
      <div className={styles.rowLabel}>
        <span className={styles.rowTitle}>{label}</span>
        <span className={styles.rowDescription}>{description}</span>
      </div>
      <div className={styles.rowControl}>{children}</div>
    </div>
  );
}

function Toggle({
  checked,
  onChange,
  ariaLabel,
}: {
  readonly checked: boolean;
  readonly onChange: (value: boolean) => void;
  readonly ariaLabel?: string;
}) {
  return (
    <button
      type="button"
      onClick={() => onChange(!checked)}
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      data-checked={checked ? "true" : "false"}
      className={styles.toggle}
    >
      <span aria-hidden="true" className={styles.toggleThumb} />
    </button>
  );
}

// ── Devices Section (QR Pairing + Remote Control) ──────

function DevicesSection() {
  const [showQr, setShowQr] = useState(false);
  const [pairing, setPairing] = useState<CompanionPairingInfo | null>(null);
  const [devices, setDevices] = useState<readonly CompanionDeviceInfo[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loadingQr, setLoadingQr] = useState(false);

  const refreshDevices = async () => {
    try {
      const nextDevices = await commands.getCompanionDevices();
      setDevices(nextDevices);
    } catch {
      setDevices([]);
    }
  };

  useEffect(() => {
    void refreshDevices();
  }, []);

  const toggleQr = async () => {
    if (showQr) {
      setShowQr(false);
      setPairing(null);
      return;
    }

    setLoadingQr(true);
    setError(null);
    try {
      const nextPairing = await commands.getCompanionPairing();
      if (!nextPairing) {
        throw new Error("Companion server unavailable");
      }
      setPairing(nextPairing);
      setShowQr(true);
      await refreshDevices();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to generate pairing QR");
    } finally {
      setLoadingQr(false);
    }
  };

  return (
    <>
      <section className={styles.section} aria-labelledby="devices-pair">
        <header className={styles.sectionHeader}>
          <h3 id="devices-pair" className={styles.sectionTitle}>
            Pair a Device
          </h3>
          <p className={styles.sectionDescription}>
            Pair your phone or tablet to control WOTANN remotely, dispatch tasks, and get notifications.
          </p>
        </header>

        <div
          className={styles.card}
          style={{ display: "flex", flexDirection: "column", alignItems: "center", textAlign: "center", padding: "var(--space-lg)" }}
        >
          <div
            style={{
              width: 56,
              height: 56,
              borderRadius: "var(--radius-lg)",
              background: "var(--surface-2)",
              border: "1px solid var(--border-subtle)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              marginBottom: "var(--space-3)",
              color: "var(--color-text-muted)",
            }}
            aria-hidden="true"
          >
            <svg width="26" height="26" viewBox="0 0 16 16" fill="none">
              <rect x="4" y="1" width="8" height="14" rx="2" stroke="currentColor" strokeWidth="1.5" />
              <path d="M7 12h2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
          </div>
          <p style={{ fontSize: "var(--font-size-sm)", fontWeight: 500, color: "var(--color-text-primary)", marginBottom: 2 }}>
            {devices.length > 0
              ? `${devices.length} device${devices.length === 1 ? "" : "s"} linked`
              : "No devices linked"}
          </p>
          <p style={{ fontSize: "var(--font-size-xs)", color: "var(--color-text-muted)", marginBottom: "var(--space-md)" }}>
            Use the QR code below or the CLI command shown beneath it.
          </p>
          <button
            type="button"
            onClick={() => { void toggleQr(); }}
            disabled={loadingQr}
            className="btn-primary btn-press"
            style={{ fontSize: "var(--font-size-sm)", padding: "8px var(--space-md)" }}
            aria-label={showQr ? "Hide QR code" : "Show QR code for device pairing"}
          >
            {loadingQr ? "Preparing QR…" : showQr ? "Hide QR Code" : "Show QR Code"}
          </button>
          {showQr && (
            <div
              style={{
                marginTop: "var(--space-md)",
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                gap: "var(--space-3)",
              }}
            >
              {/* QR code background must be pure white for scanner contrast regardless of theme. */}
              <div
                style={{
                  padding: "var(--space-3)",
                  background: "#ffffff",
                  borderRadius: "var(--radius-md)",
                  boxShadow: "0 4px 14px rgba(0,0,0,0.18)",
                }}
              >
                <QRCodeSVG value={pairing?.qrData ?? "wotann://pair"} size={180} level="M" />
              </div>
              <p style={{ fontSize: "var(--font-size-xs)", color: "var(--color-text-muted)", margin: 0 }}>
                Scan with the WOTANN iOS app
              </p>
              <p
                style={{
                  fontSize: "var(--font-size-sm)",
                  color: "var(--accent)",
                  fontFamily: "var(--wotann-font-mono)",
                  letterSpacing: "0.16em",
                  margin: 0,
                  fontWeight: 600,
                }}
              >
                PIN: {pairing?.pin ?? "------"}
              </p>
              {pairing?.expiresAt && (
                <p style={{ fontSize: "var(--font-size-2xs)", color: "var(--color-text-muted)", margin: 0 }}>
                  Expires {new Date(pairing.expiresAt).toLocaleTimeString()}
                </p>
              )}
            </div>
          )}
          {error && (
            <p style={{ fontSize: "var(--font-size-xs)", color: "var(--red)", marginTop: "var(--space-3)" }}>
              {error}
            </p>
          )}
          <p style={{ fontSize: "var(--font-size-xs)", color: "var(--color-text-muted)", marginTop: "var(--space-md)", marginBottom: 0 }}>
            Or run{" "}
            <code
              style={{
                color: "var(--accent)",
                background: "var(--accent-muted)",
                padding: "2px 6px",
                borderRadius: "var(--radius-xs)",
                fontFamily: "var(--wotann-font-mono)",
                fontSize: "var(--font-size-xs)",
              }}
            >
              wotann link
            </code>{" "}
            in your terminal.
          </p>
        </div>
      </section>

      {/* Linked Devices — RemoteControlView shows active sessions */}
      <section className={styles.section} aria-labelledby="devices-active">
        <header className={styles.sectionHeader}>
          <h3 id="devices-active" className={styles.sectionTitle}>
            Active Sessions
          </h3>
          <p className={styles.sectionDescription}>
            Devices that are currently paired and online.
          </p>
        </header>
        <RemoteControlView />
      </section>
    </>
  );
}

// ── Channels Section ────────────────────────────────────
const CHANNEL_ADAPTERS = [
  { id: "telegram", name: "Telegram", icon: "T", description: "Bot API — long polling" },
  { id: "discord", name: "Discord", icon: "D", description: "WebSocket gateway" },
  { id: "slack", name: "Slack", icon: "S", description: "Web API + Socket Mode" },
  { id: "webchat", name: "WebChat", icon: "W", description: "HTTP + SSE streaming" },
  { id: "github", name: "GitHub Bot", icon: "G", description: "Webhook — @wotann mention handler (port 7743)" },
  { id: "ide-bridge", name: "IDE Bridge", icon: "I", description: "JSON-RPC — VS Code/Cursor integration (port 7742)" },
] as const;

function ChannelsSection() {
  const [channels, setChannels] = useState<readonly { readonly id: string; readonly connected: boolean }[]>([]);
  const engineConnected = useStore((s) => s.engineConnected);

  useEffect(() => {
    if (engineConnected) {
      getChannelsStatus().then((entries) => setChannels(entries.map((e) => ({ id: e.id, connected: e.connected })))).catch(() => {});
    }
  }, [engineConnected]);

  return (
    <>
      <section className={styles.section} aria-labelledby="channels-adapters">
        <header className={styles.sectionHeader}>
          <h3 id="channels-adapters" className={styles.sectionTitle}>
            Channel Adapters
          </h3>
          <p className={styles.sectionDescription}>
            Configure messaging channels to receive and respond to messages through WOTANN.
          </p>
        </header>
        <div className={styles.sectionBodyTight}>
          {CHANNEL_ADAPTERS.map((ch) => {
            const status = channels.find((c) => c.id === ch.id);
            const isConnected = status?.connected === true;
            return (
              <div key={ch.id} className={styles.cardCompact} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "var(--space-3)" }}>
                <div className="flex items-center" style={{ gap: "var(--space-3)", minWidth: 0 }}>
                  <span
                    aria-hidden="true"
                    style={{
                      width: 32,
                      height: 32,
                      borderRadius: "var(--radius-md)",
                      background: "var(--surface-2)",
                      border: "1px solid var(--border-subtle)",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      fontSize: "var(--font-size-sm)",
                      fontWeight: 700,
                      color: "var(--color-text-secondary)",
                      flexShrink: 0,
                    }}
                  >
                    {ch.icon}
                  </span>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: "var(--font-size-sm)", fontWeight: 500, color: "var(--color-text-primary)" }}>
                      {ch.name}
                    </div>
                    <div
                      style={{
                        fontSize: "var(--font-size-xs)",
                        color: "var(--color-text-muted)",
                        whiteSpace: "nowrap",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                      }}
                    >
                      {ch.description}
                    </div>
                  </div>
                </div>
                <span className={styles.statusPill} data-tone={isConnected ? "success" : "neutral"}>
                  <span className={styles.statusDot} />
                  {isConnected ? "Connected" : "Not configured"}
                </span>
              </div>
            );
          })}
        </div>
      </section>

      {/* GitHub Bot configuration */}
      <section className={styles.section} aria-labelledby="channels-github">
        <header className={styles.sectionHeader}>
          <h3 id="channels-github" className={styles.sectionTitle}>
            GitHub Bot Configuration
          </h3>
          <p className={styles.sectionDescription}>
            Required for @wotann mentions in GitHub issues and PRs.
          </p>
        </header>
        <div className={styles.card} style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)" }}>
          <label
            htmlFor="github-webhook-secret"
            style={{
              fontSize: "var(--font-size-xs)",
              fontWeight: 500,
              color: "var(--color-text-secondary)",
              fontFamily: "var(--wotann-font-mono)",
            }}
          >
            GITHUB_WEBHOOK_SECRET
          </label>
          <input
            id="github-webhook-secret"
            type="password"
            placeholder="whsec_…"
            className={`${styles.input} ${styles.inputMono}`}
            aria-label="GitHub webhook secret"
          />
          <p style={{ fontSize: "var(--font-size-2xs)", color: "var(--color-text-muted)", margin: 0 }}>
            Set via env var or enter above. Stored in keychain.
          </p>
        </div>
      </section>

      {/* IDE Bridge status */}
      <section className={styles.section} aria-labelledby="channels-ide">
        <header className={styles.sectionHeader}>
          <h3 id="channels-ide" className={styles.sectionTitle}>
            IDE Bridge
          </h3>
          <p className={styles.sectionDescription}>
            Install the WOTANN extension in VS Code or Cursor to connect automatically.
          </p>
        </header>
        <div className={styles.cardCompact} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "var(--space-3)" }}>
          <div className="flex items-center" style={{ gap: "var(--space-3)", minWidth: 0 }}>
            <span style={{ fontSize: "var(--font-size-sm)", fontWeight: 500, color: "var(--color-text-primary)" }}>
              JSON-RPC Server
            </span>
            <span style={{ fontSize: "var(--font-size-xs)", color: "var(--color-text-muted)", fontFamily: "var(--wotann-font-mono)" }}>
              localhost:7742
            </span>
          </div>
          <span className={styles.statusPill} data-tone={engineConnected ? "success" : "neutral"}>
            <span className={styles.statusDot} />
            {engineConnected ? "Listening" : "Inactive"}
          </span>
        </div>
      </section>

      <p style={{ fontSize: "var(--font-size-xs)", color: "var(--color-text-muted)", marginTop: 0 }}>
        Set API tokens via environment variables (TELEGRAM_BOT_TOKEN, DISCORD_TOKEN, etc.) or in
        <code style={{ fontFamily: "var(--wotann-font-mono)", padding: "1px 4px", borderRadius: "var(--radius-xs)", background: "var(--surface-2)", marginLeft: 4 }}>.wotann/wotann.yaml</code>.
      </p>
    </>
  );
}

// ── Knowledge & Learning Section ───────────────────────

function KnowledgeLearningSection() {
  const [dreamRunning, setDreamRunning] = useState(false);
  const [dreamMessage, setDreamMessage] = useState("");

  const handleTriggerDream = async () => {
    setDreamRunning(true);
    setDreamMessage("Running dream cycle...");
    try {
      const result = await triggerDream();
      if (result) {
        const dreamData = result as unknown as Record<string, unknown>;
        setDreamMessage(`Dream cycle complete: ${(dreamData["promoted"] as number | undefined) ?? 0} patterns promoted, ${(dreamData["rejected"] as number | undefined) ?? 0} rejected.`);
      } else {
        setDreamMessage("Dream cycle completed.");
      }
    } catch (e) {
      setDreamMessage(`Dream cycle failed: ${String(e)}`);
    } finally {
      setDreamRunning(false);
      setTimeout(() => setDreamMessage(""), 8000);
    }
  };

  return (
    <>
      {/* Learned Patterns */}
      <section className={styles.section} aria-labelledby="knowledge-learned">
        <header className={styles.sectionHeader}>
          <h3 id="knowledge-learned" className={styles.sectionTitle}>
            Learned Patterns
          </h3>
          <p className={styles.sectionDescription}>
            WOTANN learns from your corrections, confirmations, and coding patterns. Insights are
            consolidated during dream cycles.
          </p>
        </header>
        <div className={styles.actionRow}>
          <button
            type="button"
            onClick={handleTriggerDream}
            disabled={dreamRunning}
            className="btn-primary btn-press"
            style={{
              fontSize: "var(--font-size-sm)",
              padding: "7px var(--space-md)",
              opacity: dreamRunning ? 0.7 : 1,
              cursor: dreamRunning ? "wait" : "pointer",
            }}
            aria-label="Trigger dream cycle for learning extraction"
          >
            {dreamRunning ? "Running…" : "Trigger Dream Cycle"}
          </button>
        </div>
        {dreamMessage && (
          <div
            className={styles.banner}
            data-tone={dreamMessage.includes("failed") ? "error" : "success"}
            role="status"
            aria-live="polite"
          >
            {dreamMessage}
          </div>
        )}
      </section>

      {/* Correction History */}
      <section className={styles.section} aria-labelledby="knowledge-corrections">
        <header className={styles.sectionHeader}>
          <h3 id="knowledge-corrections" className={styles.sectionTitle}>
            Correction History
          </h3>
          <p className={styles.sectionDescription}>
            Corrections are automatically detected and fed into the learning pipeline. Patterns with
            &gt;80% confidence become instincts.
          </p>
        </header>
      </section>

      {/* Context Intelligence */}
      <section className={styles.section} aria-labelledby="knowledge-context">
        <header className={styles.sectionHeader}>
          <h3 id="knowledge-context" className={styles.sectionTitle}>
            Context Intelligence
          </h3>
          <p className={styles.sectionDescription}>
            Compression and archiving systems that keep WOTANN's working memory effective.
          </p>
        </header>
        <div className={styles.sectionBodyTight}>
          {[
            {
              name: "TurboQuant",
              detail: "KV cache compression — active for Ollama models (6x effective context)",
            },
            {
              name: "VirtualContext",
              detail: "Context archiving — active at 80% pressure threshold",
            },
          ].map((entry) => (
            <div
              key={entry.name}
              className={styles.cardCompact}
              style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "var(--space-3)" }}
            >
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: "var(--font-size-sm)", fontWeight: 500, color: "var(--color-text-primary)" }}>
                  {entry.name}
                </div>
                <div style={{ fontSize: "var(--font-size-xs)", color: "var(--color-text-muted)", lineHeight: 1.5 }}>
                  {entry.detail}
                </div>
              </div>
              <span className={styles.statusPill} data-tone="success">
                <span className={styles.statusDot} />
                Active
              </span>
            </div>
          ))}
        </div>
      </section>
    </>
  );
}

// ── File Sharing (LocalSend) Section ────────────────────

interface LocalSendDevice {
  readonly alias: string;
  readonly deviceType: string;
  readonly port: number;
  readonly fingerprint: string;
}

function FileSharingSection() {
  const [devices, setDevices] = useState<readonly LocalSendDevice[]>([]);
  const [discovering, setDiscovering] = useState(false);
  const [sendingTo, setSendingTo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const startDiscovery = async () => {
    setDiscovering(true);
    setError(null);
    try {
      const { commands } = await import("../../hooks/useTauriCommand");
      const found = await commands.discoverLocalSendDevices();
      setDevices(found);
    } catch (e) {
      setError(`Discovery failed: ${String(e)}`);
    }
    setDiscovering(false);
  };

  const stopDiscovery = async () => {
    try {
      const { commands } = await import("../../hooks/useTauriCommand");
      await commands.stopLocalSendDiscovery();
    } catch {
      // Best effort
    }
    setDiscovering(false);
  };

  const sendFile = async (fingerprint: string) => {
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const selected = await open({ multiple: false });
      if (!selected) return;

      setSendingTo(fingerprint);
      setError(null);
      const { commands } = await import("../../hooks/useTauriCommand");
      await commands.sendFileLocalSend(fingerprint, selected as string);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (window as any).__wotannToast?.({ type: "success", title: "File sent", message: "Transfer complete." });
    } catch (e) {
      setError(`Send failed: ${String(e)}`);
    }
    setSendingTo(null);
  };

  const deviceIcon = (type: string): string => {
    switch (type.toLowerCase()) {
      case "phone": return "P";
      case "tablet": return "T";
      case "desktop": return "D";
      case "laptop": return "L";
      default: return "?";
    }
  };

  return (
    <>
      <section className={styles.section} aria-labelledby="filesharing-discover">
        <header className={styles.sectionHeader}>
          <h3 id="filesharing-discover" className={styles.sectionTitle}>
            LocalSend Discovery
          </h3>
          <p className={styles.sectionDescription}>
            Find nearby devices on your local network and send files using the LocalSend protocol. No internet required.
          </p>
        </header>
        <div className={styles.actionRow}>
          <button
            type="button"
            onClick={discovering ? stopDiscovery : startDiscovery}
            className="btn-primary btn-press"
            style={{
              fontSize: "var(--font-size-sm)",
              padding: "7px var(--space-md)",
              background: discovering ? "var(--surface-3)" : "var(--accent)",
              color: discovering ? "var(--color-text-secondary)" : "white",
            }}
            aria-label={discovering ? "Stop discovering devices" : "Discover nearby devices"}
          >
            {discovering ? "Stop Discovery" : "Discover Devices"}
          </button>
          <span className={styles.statusPill} data-tone={discovering ? "warning" : "neutral"}>
            <span className={styles.statusDot} />
            {discovering ? "Discovering…" : "Idle"}
          </span>
        </div>

        {/* Error message */}
        {error && (
          <div className={styles.banner} data-tone="error" role="alert">
            {error}
          </div>
        )}
      </section>

      {/* Device list */}
      <section className={styles.section} aria-labelledby="filesharing-devices">
        <header className={styles.sectionHeader}>
          <h3 id="filesharing-devices" className={styles.sectionTitle}>
            Available Devices{devices.length > 0 ? ` (${devices.length})` : ""}
          </h3>
          <p className={styles.sectionDescription}>
            Devices must be on the same local network with LocalSend enabled. Files transfer peer-to-peer.
          </p>
        </header>
        {devices.length > 0 ? (
          <div className={styles.sectionBodyTight}>
            {devices.map((device) => (
              <div
                key={device.fingerprint}
                className={styles.cardCompact}
                style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "var(--space-3)" }}
              >
                <div className="flex items-center" style={{ gap: "var(--space-3)", minWidth: 0 }}>
                  <span
                    aria-hidden="true"
                    style={{
                      width: 32,
                      height: 32,
                      borderRadius: "var(--radius-md)",
                      background: "var(--surface-2)",
                      border: "1px solid var(--border-subtle)",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      fontSize: "var(--font-size-sm)",
                      fontWeight: 700,
                      color: "var(--color-text-secondary)",
                      flexShrink: 0,
                    }}
                  >
                    {deviceIcon(device.deviceType)}
                  </span>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: "var(--font-size-sm)", fontWeight: 500, color: "var(--color-text-primary)" }}>
                      {device.alias}
                    </div>
                    <div
                      style={{
                        fontSize: "var(--font-size-xs)",
                        color: "var(--color-text-muted)",
                        whiteSpace: "nowrap",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                      }}
                    >
                      {device.deviceType} · port {device.port}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => sendFile(device.fingerprint)}
                  disabled={sendingTo === device.fingerprint}
                  className="btn-secondary btn-press"
                  style={{
                    fontSize: "var(--font-size-xs)",
                    padding: "5px var(--space-3)",
                    cursor: sendingTo === device.fingerprint ? "wait" : "pointer",
                  }}
                  aria-label={`Send file to ${device.alias}`}
                >
                  {sendingTo === device.fingerprint ? "Sending…" : "Send File"}
                </button>
              </div>
            ))}
          </div>
        ) : (
          !discovering && (
            <div className={styles.empty}>
              <div className={styles.emptyIcon} aria-hidden="true">
                <svg width="20" height="20" viewBox="0 0 16 16" fill="none">
                  <circle cx="8" cy="8" r="5" stroke="currentColor" strokeWidth="1.5" />
                  <path d="M2 8h2M12 8h2M8 2v2M8 12v2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                </svg>
              </div>
              <p className={styles.emptyTitle}>No devices found</p>
              <p className={styles.emptyDescription}>
                Click <strong>Discover Devices</strong> to scan your local network for LocalSend-enabled hosts.
              </p>
            </div>
          )
        )}
      </section>
    </>
  );
}

// ── Automations Section ─────────────────────────────────
interface AutomationRule {
  readonly id: string;
  readonly name: string;
  readonly trigger: string;
  readonly schedule?: string;
  readonly enabled: boolean;
}

function AutomationsSection() {
  const [automations, setAutomations] = useState<readonly AutomationRule[]>([]);

  // Load automations from engine on mount
  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const { getCronJobs } = await import("../../store/engine");
        const jobs = await getCronJobs();
        if (!cancelled && jobs) {
          setAutomations(jobs.map((j) => ({
            id: j.id,
            name: j.name,
            trigger: "cron" as const,
            schedule: j.schedule,
            enabled: j.enabled,
          })));
        }
      } catch { /* engine not available */ }
    }
    load();
    return () => { cancelled = true; };
  }, []);
  const [showNewForm, setShowNewForm] = useState(false);
  const [newName, setNewName] = useState("");
  const [newTrigger, setNewTrigger] = useState("cron");

  const toggleAutomation = (id: string) => {
    setAutomations((prev) =>
      prev.map((a) => (a.id === id ? { ...a, enabled: !a.enabled } : a))
    );
  };

  const addRule = () => {
    if (!newName.trim()) return;
    const rule: AutomationRule = {
      id: `auto-${Date.now()}`,
      name: newName.trim(),
      trigger: newTrigger,
      schedule: newTrigger === "cron" ? "0 9 * * *" : undefined,
      enabled: true,
    };
    setAutomations((prev) => [...prev, rule]);
    setNewName("");
    setShowNewForm(false);
  };

  const removeRule = (id: string) => {
    setAutomations((prev) => prev.filter((a) => a.id !== id));
  };

  return (
    <>
      <section className={styles.section} aria-labelledby="automations-rules">
        <header className={styles.sectionHeader}>
          <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: "var(--space-md)" }}>
            <div>
              <h3 id="automations-rules" className={styles.sectionTitle}>
                Automation Rules
              </h3>
              <p className={styles.sectionDescription}>
                Event-driven agents triggered by GitHub PRs, Slack messages, cron schedules, or file changes.
              </p>
            </div>
            <button
              type="button"
              className="btn-secondary btn-press"
              style={{ fontSize: "var(--font-size-xs)", padding: "5px var(--space-3)", flexShrink: 0 }}
              onClick={() => setShowNewForm(!showNewForm)}
              aria-expanded={showNewForm}
            >
              {showNewForm ? "Cancel" : "+ New Rule"}
            </button>
          </div>
        </header>

        {showNewForm && (
          <div
            className={styles.card}
            style={{ display: "flex", alignItems: "center", gap: "var(--space-2)" }}
          >
            <input
              type="text"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="Rule name…"
              autoFocus
              className={styles.input}
              style={{ flex: 1 }}
              onKeyDown={(e) => { if (e.key === "Enter") addRule(); }}
              aria-label="Automation rule name"
            />
            <select
              value={newTrigger}
              onChange={(e) => setNewTrigger(e.target.value)}
              className={styles.select}
              style={{ width: 120 }}
              aria-label="Trigger type"
            >
              <option value="cron">Cron</option>
              <option value="github">GitHub</option>
              <option value="filesystem">File Watch</option>
              <option value="slack">Slack</option>
            </select>
            <button
              type="button"
              onClick={addRule}
              className="btn-primary btn-press"
              style={{ fontSize: "var(--font-size-xs)", padding: "6px var(--space-md)", flexShrink: 0 }}
            >
              Add
            </button>
          </div>
        )}

        {automations.length === 0 && !showNewForm ? (
          <div className={styles.empty}>
            <div className={styles.emptyIcon} aria-hidden="true">
              <svg width="20" height="20" viewBox="0 0 16 16" fill="none">
                <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.5" />
                <path d="M8 5v3l2 1.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
              </svg>
            </div>
            <p className={styles.emptyTitle}>No automation rules</p>
            <p className={styles.emptyDescription}>
              Create a rule to run agents on a schedule or in response to GitHub, file, or Slack events.
            </p>
          </div>
        ) : (
          <div className={styles.sectionBodyTight}>
            {automations.map((a) => (
              <div
                key={a.id}
                className={styles.cardCompact}
                style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "var(--space-3)" }}
              >
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="flex items-center" style={{ gap: "var(--space-2)" }}>
                    <span style={{ fontSize: "var(--font-size-sm)", fontWeight: 500, color: "var(--color-text-primary)" }}>
                      {a.name}
                    </span>
                    <button
                      type="button"
                      onClick={() => removeRule(a.id)}
                      style={{
                        fontSize: "var(--font-size-2xs)",
                        color: "var(--color-text-dim)",
                        background: "transparent",
                        border: "none",
                        cursor: "pointer",
                        padding: "2px 6px",
                        borderRadius: "var(--radius-xs)",
                        transition: "color 160ms var(--wotann-ease-productive), background 160ms var(--wotann-ease-productive)",
                      }}
                      aria-label={`Remove ${a.name}`}
                      onMouseEnter={(e) => {
                        e.currentTarget.style.color = "var(--red)";
                        e.currentTarget.style.background = "rgba(var(--red-rgb, 239, 68, 68), 0.08)";
                      }}
                      onMouseLeave={(e) => {
                        e.currentTarget.style.color = "var(--color-text-dim)";
                        e.currentTarget.style.background = "transparent";
                      }}
                    >
                      Remove
                    </button>
                  </div>
                  <div className="flex items-center" style={{ gap: "var(--space-2)", marginTop: 4 }}>
                    <span
                      style={{
                        fontSize: "var(--font-size-2xs)",
                        padding: "1px 6px",
                        borderRadius: "var(--radius-xs)",
                        background: "var(--surface-2)",
                        color: "var(--color-text-secondary)",
                        fontWeight: 500,
                        textTransform: "uppercase",
                        letterSpacing: 0.04,
                      }}
                    >
                      {a.trigger}
                    </span>
                    {a.schedule && (
                      <span
                        style={{
                          fontSize: "var(--font-size-2xs)",
                          color: "var(--color-text-muted)",
                          fontFamily: "var(--wotann-font-mono)",
                        }}
                      >
                        {a.schedule}
                      </span>
                    )}
                  </div>
                </div>
                <Toggle checked={a.enabled} onChange={() => toggleAutomation(a.id)} ariaLabel={`Enable ${a.name}`} />
              </div>
            ))}
          </div>
        )}

        <p style={{ fontSize: "var(--font-size-xs)", color: "var(--color-text-muted)", margin: 0 }}>
          Rules are stored in <code style={{ fontFamily: "var(--wotann-font-mono)", padding: "1px 4px", borderRadius: "var(--radius-xs)", background: "var(--surface-2)" }}>.wotann/triggers.yaml</code> and executed by the KAIROS daemon.
        </p>
      </section>
    </>
  );
}

// ── Recommended models — derived from daemon's auto-update.ts ──
// `models.recommended` returns the canonical curated list (single source
// of truth, kept in src/daemon/auto-update.ts). The friendly-name table
// below adds display metadata for known IDs; unknown IDs fall back to
// title-case of the ID. Adding a model only requires editing
// auto-update.ts — no UI edit needed for it to appear here.
interface RecommendedModel {
  readonly id: string;
  readonly name: string;
  readonly description: string;
}
const MODEL_DISPLAY_OVERRIDES: Readonly<Record<string, { name: string; description: string }>> = {
  // Coding-focused
  "qwen3-coder-next": { name: "Qwen3 Coder Next", description: "Alibaba's frontier coding model — top of HumanEval" },
  "devstral": { name: "Devstral", description: "Mistral's coding model with deep IDE awareness" },
  "codestral": { name: "Codestral", description: "Mistral's code-specialized model" },
  "deepseek-coder-v2:16b": { name: "DeepSeek Coder V2 16B", description: "Strong coding benchmarks at 16B scale" },
  "codellama:7b": { name: "Code Llama 7B", description: "Meta's code-specialized 7B model" },
  // General
  "gemma4": { name: "Gemma 4", description: "Google's efficient general model" },
  "gemma4:2b": { name: "Gemma 4 2B", description: "Tiny variant for ultra-fast local inference" },
  "gemma3:4b": { name: "Gemma 3 4B", description: "Google's efficient 4B model" },
  "llama4": { name: "Llama 4", description: "Meta's flagship general model" },
  "llama4:scout": { name: "Llama 4 Scout", description: "Smaller Llama 4 variant" },
  "llama3.2:3b": { name: "Llama 3.2 3B", description: "Meta's compact 3B model — fast local inference" },
  "phi-4": { name: "Phi-4", description: "Microsoft's reasoning-focused compact model" },
  "phi-4-mini": { name: "Phi-4 Mini", description: "Tiny Phi-4 variant for low-RAM hardware" },
  "mistral-large": { name: "Mistral Large", description: "Mistral AI's flagship general model" },
  "mistral:7b": { name: "Mistral 7B", description: "Mistral AI's balanced 7B model" },
  "qwen3:4b": { name: "Qwen 3 4B", description: "Alibaba's strong multilingual 4B model" },
  // Reasoning
  "deepseek-r1": { name: "DeepSeek R1", description: "Reasoning model with strong chain-of-thought" },
  "qwen3.5:27b": { name: "Qwen 3.5 27B", description: "Reasoning + multilingual 27B model" },
  // Multilingual
  "glm-5": { name: "GLM-5", description: "Tsinghua/Zhipu multilingual model" },
  "glm-5.1": { name: "GLM-5.1", description: "Updated GLM with stronger English" },
};
function decorateModel(id: string): RecommendedModel {
  const meta = MODEL_DISPLAY_OVERRIDES[id];
  if (meta) return { id, name: meta.name, description: meta.description };
  // Fallback: title-case the model id; no canned description so we never
  // lie about a model we haven't curated.
  const name = id
    .split(/[:\-_]/)
    .map((part) => (part.length ? part[0]!.toUpperCase() + part.slice(1) : part))
    .join(" ");
  return { id, name, description: "Local model (Ollama)" };
}

// ── Advanced Section ────────────────────────────────────
function AdvancedSection() {
  const engineConnected = useStore((s) => s.engineConnected);
  const providers = useStore((s) => s.providers);
  const settings = useStore((s) => s.settings);
  const updateSetting = useStore((s) => s.updateSetting);
  const [restarting, setRestarting] = useState(false);
  const [restartMessage, setRestartMessage] = useState("");
  const [showClearConfirm, setShowClearConfirm] = useState(false);
  const [diagnostics, setDiagnostics] = useState<readonly { name: string; passed: boolean; message: string }[]>([]);
  const [runningDiag, setRunningDiag] = useState(false);
  const [camoufoxAvailable, setCamoufoxAvailable] = useState<boolean | null>(null);

  // Model Updates state
  const [installedModels, setInstalledModels] = useState<readonly string[]>([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const [pullingModel, setPullingModel] = useState<string | null>(null);
  const [pullMessage, setPullMessage] = useState("");
  // Recommended models — fetched from daemon `models.recommended` RPC so
  // a new entry in auto-update.ts surfaces here without a Desktop edit.
  const [recommendedModels, setRecommendedModels] = useState<readonly RecommendedModel[]>([]);

  // Fetch recommended models from daemon on mount.
  useEffect(() => {
    let cancelled = false;
    async function loadRecommended() {
      try {
        const { commands } = await import("../../hooks/useTauriCommand");
        const response = await commands.rpcCall("models.recommended");
        if (cancelled) return;
        const ids = Array.isArray((response as { models?: unknown }).models)
          ? ((response as { models: unknown[] }).models.filter(
              (x): x is string => typeof x === "string",
            ))
          : [];
        setRecommendedModels(ids.map(decorateModel));
      } catch {
        if (!cancelled) setRecommendedModels([]);
      }
    }
    loadRecommended();
    return () => { cancelled = true; };
  }, []);

  // Derive installed Ollama models from providers store data
  const ollamaProvider = providers.find((p) => p.id === "ollama");
  const ollamaModelIds = ollamaProvider?.models.map((m) => m.id) ?? [];

  // Check Camoufox availability on mount
  useEffect(() => {
    let cancelled = false;
    async function checkCamoufox() {
      try {
        const { commands: cmds } = await import("../../hooks/useTauriCommand");
        const result = await cmds.getCamoufoxStatus();
        if (!cancelled) setCamoufoxAvailable(result.available);
      } catch {
        if (!cancelled) setCamoufoxAvailable(false);
      }
    }
    checkCamoufox();
    return () => { cancelled = true; };
  }, []);

  const checkForModels = async () => {
    setLoadingModels(true);
    try {
      const { commands } = await import("../../hooks/useTauriCommand");
      const models = await commands.listOllamaModels();
      setInstalledModels(models);
    } catch {
      // Use provider store data as fallback
      setInstalledModels(ollamaModelIds);
    } finally {
      setLoadingModels(false);
    }
  };

  const handlePullModel = async (modelId: string) => {
    setPullingModel(modelId);
    setPullMessage(`Pulling ${modelId}...`);
    try {
      const { commands } = await import("../../hooks/useTauriCommand");
      const result = await commands.pullOllamaModel(modelId);
      setPullMessage(result || `${modelId} installed successfully`);
      // Refresh model list
      await checkForModels();
    } catch (e) {
      setPullMessage(`Failed to pull ${modelId}: ${String(e)}`);
    } finally {
      setPullingModel(null);
      setTimeout(() => setPullMessage(""), 5000);
    }
  };

  // Combine installed from both sources
  const allInstalled = [...new Set([...installedModels, ...ollamaModelIds])];
  const notInstalled = recommendedModels.filter(
    (m) => !allInstalled.some((installed) => installed.includes(m.id.split(":")[0] ?? "")),
  );

  const handleRestart = async () => {
    setRestarting(true);
    setRestartMessage("Stopping engine...");
    try {
      await stopEngine();
      setRestartMessage("Starting engine...");
      await startEngine();
      setRestartMessage("Reconnecting...");
      await initializeFromEngine();
      setRestartMessage("Engine restarted successfully");
    } catch (e) {
      setRestartMessage(`Restart failed: ${String(e)}`);
    } finally {
      setRestarting(false);
      setTimeout(() => setRestartMessage(""), 5000);
    }
  };

  const handleDiagnostics = async () => {
    setRunningDiag(true);
    try {
      const results = await runDoctor();
      setDiagnostics(results?.map((r) => ({ name: r.name ?? "Check", passed: r.status === "ok" || r.status === "pass", message: r.detail ?? "" })) ?? []);
    } catch {
      setDiagnostics([{ name: "Error", passed: false, message: "Failed to run diagnostics" }]);
    } finally {
      setRunningDiag(false);
    }
  };

  return (
    <>
      {/* Engine Controls */}
      <section className={styles.section} aria-labelledby="advanced-engine">
        <header className={styles.sectionHeader}>
          <h3 id="advanced-engine" className={styles.sectionTitle}>
            Engine Controls
          </h3>
          <p className={styles.sectionDescription}>
            Lifecycle controls for the KAIROS daemon process.
          </p>
        </header>
        <div className={styles.card} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "var(--space-md)" }}>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: "var(--font-size-sm)", fontWeight: 500, color: "var(--color-text-primary)" }}>
              KAIROS Daemon
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: "var(--space-2)", marginTop: 4 }}>
              <span
                aria-hidden="true"
                style={{
                  width: 6,
                  height: 6,
                  borderRadius: "50%",
                  background: engineConnected ? "var(--green)" : "var(--red)",
                  boxShadow: engineConnected
                    ? `0 0 6px rgba(var(--green-rgb, 74, 222, 128), 0.5)`
                    : "none",
                }}
              />
              <span style={{ fontSize: "var(--font-size-xs)", color: "var(--color-text-muted)" }}>
                {engineConnected ? "Running" : "Not running"}
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={handleRestart}
            disabled={restarting}
            className="btn-secondary btn-press"
            style={{ fontSize: "var(--font-size-xs)", padding: "6px var(--space-3)", display: "inline-flex", alignItems: "center", gap: "var(--space-2)", flexShrink: 0 }}
            aria-label="Restart engine"
          >
            {restarting ? (
              <ValknutSpinner size={12} color="var(--accent)" label="Restarting" />
            ) : (
              <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path d="M2 8a6 6 0 0110.89-3.48M14 8a6 6 0 01-10.89 3.48M14 2v4h-4M2 14v-4h4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            )}
            {restarting ? "Restarting…" : "Restart Engine"}
          </button>
        </div>
        {restartMessage && (
          <div className={styles.banner} data-tone={restartMessage.includes("fail") ? "error" : "success"} role="status">
            {restartMessage}
          </div>
        )}
      </section>

      {/* Diagnostics */}
      <section className={styles.section} aria-labelledby="advanced-diagnostics">
        <header className={styles.sectionHeader}>
          <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: "var(--space-md)" }}>
            <div>
              <h3 id="advanced-diagnostics" className={styles.sectionTitle}>
                Diagnostics
              </h3>
              <p className={styles.sectionDescription}>
                Runs the daemon's full health check suite (network, providers, hooks, MCP).
              </p>
            </div>
            <button
              type="button"
              onClick={handleDiagnostics}
              disabled={runningDiag}
              className="btn-secondary btn-press"
              style={{ fontSize: "var(--font-size-xs)", padding: "6px var(--space-3)", flexShrink: 0 }}
              aria-label="Run health check"
            >
              {runningDiag ? "Running…" : "Run Health Check"}
            </button>
          </div>
        </header>
        {diagnostics.length > 0 && (
          <div className={styles.card} style={{ padding: "var(--space-2) 0", display: "flex", flexDirection: "column" }}>
            {diagnostics.map((d) => (
              <div
                key={d.name}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  padding: "6px var(--space-md)",
                  fontSize: "var(--font-size-xs)",
                  color: "var(--color-text-secondary)",
                  gap: "var(--space-3)",
                }}
              >
                <span style={{ display: "flex", alignItems: "center", gap: "var(--space-2)" }}>
                  <span
                    style={{
                      fontFamily: "var(--wotann-font-mono)",
                      fontSize: 10,
                      fontWeight: 700,
                      letterSpacing: 0.06,
                      padding: "1px 5px",
                      borderRadius: "var(--radius-xs)",
                      background: d.passed
                        ? "rgba(var(--green-rgb, 74, 222, 128), 0.12)"
                        : "rgba(var(--red-rgb, 239, 68, 68), 0.12)",
                      color: d.passed ? "var(--green)" : "var(--red)",
                    }}
                  >
                    {d.passed ? "PASS" : "FAIL"}
                  </span>
                  <span style={{ color: "var(--color-text-primary)" }}>{d.name}</span>
                </span>
                {d.message && (
                  <span style={{ color: "var(--color-text-dim)", fontSize: "var(--font-size-2xs)", fontFamily: "var(--wotann-font-mono)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                    {d.message}
                  </span>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Model Updates */}
      <section className={styles.section} aria-labelledby="advanced-models">
        <header className={styles.sectionHeader}>
          <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: "var(--space-md)" }}>
            <div>
              <h3 id="advanced-models" className={styles.sectionTitle}>
                Model Updates
              </h3>
              <p className={styles.sectionDescription}>
                Manage local Ollama models. Installed models work offline.
              </p>
            </div>
            <button
              type="button"
              onClick={checkForModels}
              disabled={loadingModels}
              className="btn-secondary btn-press"
              style={{ fontSize: "var(--font-size-xs)", padding: "6px var(--space-3)", flexShrink: 0 }}
              aria-label="Check for model updates"
            >
              {loadingModels ? "Checking…" : "Check for Updates"}
            </button>
          </div>
        </header>

        {/* Currently installed models */}
        {allInstalled.length > 0 && (
          <div>
            <p style={{ fontSize: "var(--font-size-xs)", fontWeight: 600, color: "var(--color-text-secondary)", marginBottom: "var(--space-2)", textTransform: "uppercase", letterSpacing: 0.05 }}>
              Installed
            </p>
            <div style={{ display: "flex", flexWrap: "wrap", gap: "var(--space-2)" }}>
              {allInstalled.map((modelId) => (
                <span
                  key={modelId}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "var(--space-2)",
                    padding: "3px var(--space-3)",
                    borderRadius: "var(--radius-pill)",
                    fontSize: "var(--font-size-2xs)",
                    fontFamily: "var(--wotann-font-mono)",
                    background: "var(--surface-2)",
                    color: "var(--color-text-secondary)",
                    border: "1px solid var(--border-subtle)",
                  }}
                >
                  <span style={{ width: 5, height: 5, borderRadius: "50%", background: "var(--green)", flexShrink: 0 }} />
                  {modelId}
                </span>
              ))}
            </div>
          </div>
        )}

        {/* Recommended models not yet installed */}
        {notInstalled.length > 0 && (
          <div>
            <p style={{ fontSize: "var(--font-size-xs)", fontWeight: 600, color: "var(--color-text-secondary)", marginBottom: "var(--space-2)", textTransform: "uppercase", letterSpacing: 0.05 }}>
              Recommended
            </p>
            <div className={styles.sectionBodyTight}>
              {notInstalled.map((model) => (
                <div
                  key={model.id}
                  className={styles.cardCompact}
                  style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "var(--space-3)" }}
                >
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: "var(--font-size-sm)", fontWeight: 500, color: "var(--color-text-primary)" }}>
                      {model.name}
                    </div>
                    <div style={{ fontSize: "var(--font-size-xs)", color: "var(--color-text-muted)", lineHeight: 1.5 }}>
                      {model.description}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handlePullModel(model.id)}
                    disabled={pullingModel !== null}
                    className="btn-secondary btn-press"
                    style={{
                      fontSize: "var(--font-size-xs)",
                      padding: "5px var(--space-3)",
                      display: "inline-flex",
                      alignItems: "center",
                      gap: "var(--space-2)",
                      flexShrink: 0,
                    }}
                    aria-label={`Pull ${model.name}`}
                  >
                    {pullingModel === model.id ? (
                      <ValknutSpinner size={10} color="var(--accent)" label={`Pulling ${model.id}`} />
                    ) : (
                      <svg width="10" height="10" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                        <path d="M8 2v8M4 6l4 4 4-4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                        <path d="M2 12h12" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                      </svg>
                    )}
                    {pullingModel === model.id ? "Pulling…" : "Pull"}
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {allInstalled.length === 0 && notInstalled.length === 0 && !loadingModels && (
          <div className={styles.empty}>
            <div className={styles.emptyIcon} aria-hidden="true">
              <svg width="20" height="20" viewBox="0 0 16 16" fill="none">
                <path d="M8 2v8M4 6l4 4 4-4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                <path d="M2 14h12" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
              </svg>
            </div>
            <p className={styles.emptyTitle}>No models scanned yet</p>
            <p className={styles.emptyDescription}>
              Click <strong>Check for Updates</strong> above to scan available local models.
            </p>
          </div>
        )}

        {pullMessage && (
          <div className={styles.banner} data-tone={pullMessage.includes("Failed") ? "error" : "success"} role="status">
            {pullMessage}
          </div>
        )}
      </section>

      {/* Stealth Browsing (Camoufox) */}
      <section className={styles.section} aria-labelledby="advanced-stealth">
        <header className={styles.sectionHeader}>
          <h3 id="advanced-stealth" className={styles.sectionTitle}>
            Stealth Browsing
          </h3>
          <p className={styles.sectionDescription}>
            Anti-detect browser used for web automation tasks.
          </p>
        </header>
        <div className={styles.card}>
          <SettingRow
            label="Stealth Browsing (Camoufox)"
            description="Use anti-detect browser for web tasks. Requires camoufox Python package."
          >
            <div style={{ display: "flex", alignItems: "center", gap: "var(--space-3)" }}>
              {camoufoxAvailable !== null && (
                <span className={styles.statusPill} data-tone={camoufoxAvailable ? "success" : "neutral"}>
                  <span className={styles.statusDot} />
                  {camoufoxAvailable ? "Installed" : "Not installed"}
                </span>
              )}
              <Toggle
                checked={(settings as unknown as Record<string, unknown>)["stealthBrowsing"] as boolean ?? false}
                onChange={(v) => updateSetting("stealthBrowsing" as keyof typeof settings, v as never)}
                ariaLabel="Stealth Browsing"
              />
            </div>
          </SettingRow>
          {!camoufoxAvailable && camoufoxAvailable !== null && (
            <p style={{ fontSize: "var(--font-size-xs)", color: "var(--color-text-muted)", marginTop: "var(--space-2)" }}>
              Install with{" "}
              <code style={{ fontFamily: "var(--wotann-font-mono)", padding: "1px 4px", borderRadius: "var(--radius-xs)", background: "var(--surface-2)" }}>
                pip install camoufox && python -m camoufox fetch
              </code>
            </p>
          )}
        </div>
      </section>

      {/* Danger Zone */}
      <section className={styles.section} aria-labelledby="advanced-danger">
        <header className={styles.sectionHeader}>
          <h3 id="advanced-danger" className={styles.sectionTitle}>
            <span className={styles.dangerLabel} style={{ display: "inline-flex" }}>
              <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path d="M8 1l7 13H1L8 1z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
                <path d="M8 6v3M8 11v.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
              </svg>
              Danger Zone
            </span>
          </h3>
          <p className={styles.sectionDescription}>
            Destructive operations. Most cannot be undone.
          </p>
        </header>
        <div className={styles.dangerZone}>
          <SettingRow label="Reset onboarding" description="Re-run the first-launch setup wizard">
            <button
              type="button"
              onClick={() => { localStorage.removeItem("wotann-onboarding-complete"); window.location.reload(); }}
              className="btn-danger btn-press"
              style={{ fontSize: "var(--font-size-xs)", padding: "5px var(--space-3)" }}
              aria-label="Reset onboarding"
            >
              Reset
            </button>
          </SettingRow>
          <SettingRow label="Clear all data" description="Delete memory database, settings, and conversation history">
            <button
              type="button"
              onClick={() => setShowClearConfirm(true)}
              className="btn-danger btn-press"
              style={{ fontSize: "var(--font-size-xs)", padding: "5px var(--space-3)" }}
              aria-label="Clear all data"
            >
              Clear All
            </button>
          </SettingRow>
          {/* PHASE C — GDPR Article 20 + 17. Calls the daemon directly via
              the new generic Tauri rpc_call bridge — no clipboard hack. */}
          <SettingRow label="Export My Data (GDPR Article 20)" description="Bundles ~/.wotann (memory, settings, conversations) into a tar.gz on the desktop.">
            <button
              type="button"
              onClick={async () => {
                try {
                  const result = (await commands.rpcCall("gdpr.export")) as
                    | { path?: string }
                    | null;
                  alert(
                    result?.path
                      ? `Exported to: ${result.path}`
                      : "Export started — check ~/.wotann/exports/ for the bundle.",
                  );
                } catch (err) {
                  alert(`Export failed: ${err instanceof Error ? err.message : String(err)}`);
                }
              }}
              className="btn-secondary btn-press"
              style={{ fontSize: "var(--font-size-xs)", padding: "5px var(--space-3)" }}
              aria-label="Export my data"
            >
              Export Now
            </button>
          </SettingRow>
          <SettingRow label="Delete Everything (GDPR Article 17)" description="Wipes ~/.wotann (memory, cache, credentials). No recovery. Run Export first if you want a backup.">
            <button
              type="button"
              onClick={async () => {
                if (!confirm("Permanently delete ~/.wotann? This is irreversible.")) return;
                try {
                  await commands.rpcCall("gdpr.delete", { confirm: true });
                  alert("Deleted. Restart WOTANN to re-initialise from scratch.");
                } catch (err) {
                  alert(`Delete failed: ${err instanceof Error ? err.message : String(err)}`);
                }
              }}
              className="btn-danger btn-press"
              style={{ fontSize: "var(--font-size-xs)", padding: "5px var(--space-3)" }}
              aria-label="Delete everything"
            >
              Delete Now
            </button>
          </SettingRow>
          <SettingRow label="Trusted Workspaces" description="View and manage which workspaces have command-execution trust on the daemon.">
            <button
              type="button"
              onClick={async () => {
                try {
                  const result = (await commands.rpcCall("workspace.trust.list")) as
                    | { workspaces?: { path: string; trustedAt: number }[] }
                    | null;
                  const list = result?.workspaces ?? [];
                  alert(
                    list.length === 0
                      ? "No trusted workspaces yet. Use the CLI to add one: wotann trust <path>"
                      : `Trusted workspaces:\n${list.map((w) => "• " + w.path).join("\n")}`,
                  );
                } catch (err) {
                  alert(`Failed: ${err instanceof Error ? err.message : String(err)}`);
                }
              }}
              className="btn-secondary btn-press"
              style={{ fontSize: "var(--font-size-xs)", padding: "5px var(--space-3)" }}
              aria-label="View trusted workspaces"
            >
              View List
            </button>
          </SettingRow>
        </div>
      </section>

      {/* Version Info */}
      <section
        style={{
          paddingTop: "var(--space-md)",
          borderTop: "1px solid var(--border-subtle)",
          display: "flex",
          flexDirection: "column",
          gap: 2,
        }}
        aria-label="Version information"
      >
        <p style={{ fontSize: "var(--font-size-xs)", color: "var(--color-text-secondary)", margin: 0, fontWeight: 500 }}>
          WOTANN Desktop v0.1.0
        </p>
        <p style={{ fontSize: "var(--font-size-xs)", color: "var(--color-text-muted)", margin: 0 }}>
          Tauri v2 · React 19 · Tailwind v4 · Zustand 4
        </p>
        <p
          style={{
            fontSize: "var(--font-size-2xs)",
            color: "var(--color-text-dim)",
            marginTop: "var(--space-2)",
            fontFamily: "var(--wotann-font-mono)",
          }}
        >
          wotann.com
        </p>
      </section>

      {/* Clear data confirmation modal — Liquid Glass strong tier overlay. */}
      {showClearConfirm && (
        <div
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 50,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            background: "rgba(0,0,0,0.6)",
            backdropFilter: "blur(8px)",
            WebkitBackdropFilter: "blur(8px)",
            padding: "var(--space-md)",
          }}
          onClick={() => setShowClearConfirm(false)}
          role="dialog"
          aria-modal="true"
          aria-labelledby="clear-data-modal-title"
        >
          <div
            className="liquid-glass"
            data-glass-tier="strong"
            onClick={(e) => e.stopPropagation()}
            style={{
              borderRadius: "var(--radius-xl)",
              padding: "var(--space-lg)",
              maxWidth: 420,
              width: "100%",
            }}
          >
            <h3
              id="clear-data-modal-title"
              style={{
                fontSize: "var(--font-size-lg)",
                fontWeight: 600,
                color: "var(--color-text-primary)",
                margin: "0 0 var(--space-3)",
                display: "flex",
                alignItems: "center",
                gap: "var(--space-3)",
              }}
            >
              <span
                style={{
                  width: 32,
                  height: 32,
                  borderRadius: "50%",
                  background: "rgba(var(--red-rgb, 239, 68, 68), 0.12)",
                  color: "var(--red)",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  flexShrink: 0,
                }}
                aria-hidden="true"
              >
                <svg width="18" height="18" viewBox="0 0 16 16" fill="none">
                  <path d="M8 1l7 13H1L8 1z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
                  <path d="M8 6v3M8 11v.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                </svg>
              </span>
              Clear All Data?
            </h3>
            <p
              style={{
                fontSize: "var(--font-size-sm)",
                color: "var(--color-text-secondary)",
                margin: "0 0 var(--space-lg)",
                lineHeight: 1.55,
              }}
            >
              This will permanently delete your memory database, settings, conversation history, and all
              WOTANN data. This cannot be undone.
            </p>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: "var(--space-2)" }}>
              <button
                type="button"
                onClick={() => setShowClearConfirm(false)}
                className="btn-secondary btn-press"
                style={{ padding: "8px var(--space-md)", fontSize: "var(--font-size-sm)" }}
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={async () => {
                  setShowClearConfirm(false);
                  const { commands: cmds } = await import("../../hooks/useTauriCommand");
                  await cmds.clearMemory();
                  localStorage.clear();
                  window.location.reload();
                }}
                className="btn-danger btn-press"
                style={{ padding: "8px var(--space-md)", fontSize: "var(--font-size-sm)" }}
              >
                Delete Everything
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
