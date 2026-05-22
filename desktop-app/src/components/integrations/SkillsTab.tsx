/**
 * SkillsTab — grid of skill cards with search + right-drawer reader.
 * RPCs: skills.list (via commands.getSkills), skills.search
 *       (via commands.searchSkills), skills.read.
 *
 * Cross-surface parity: the prior `safeInvoke("get_skills")` swallowed
 * RPC errors and never used the typed daemon client. We now call the
 * typed `commands.getSkills` (mirrors the iOS `daemonRpc.call("skills.list")`
 * pattern) and surface RPC errors instead of silently rendering an empty
 * grid. The search box additionally fans out to `skills.search` for
 * fuzzy matching when the query is non-trivial.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { JSX } from "react";
import { commands } from "../../hooks/useTauriCommand";
import type { SkillTelemetryCorpus } from "../../hooks/useTauriCommand";
import { PALETTE, safeInvoke } from "./IntegrationsView";

interface Skill {
  readonly name: string;
  readonly description?: string;
  readonly tags?: readonly string[];
  readonly category?: string;
  readonly available?: boolean;
  readonly content?: string;
}

interface Props { readonly onRefresh?: () => Promise<void> | void }

export function SkillsTab({ onRefresh: _onRefresh }: Props) {
  const [skills, setSkills] = useState<readonly Skill[]>([]);
  const [serverFiltered, setServerFiltered] = useState<readonly Skill[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [openName, setOpenName] = useState<string | null>(null);
  const [drawerContent, setDrawerContent] = useState<string | null>(null);
  const [drawerTelemetry, setDrawerTelemetry] = useState<SkillTelemetryCorpus | null>(null);
  const [drawerTelemetryError, setDrawerTelemetryError] = useState<string | null>(null);
  const [drawerLoading, setDrawerLoading] = useState(false);
  const searchTokenRef = useRef(0);
  // Cross-surface parity: closes the "skills.install FEATURE-ABSENT on
  // all 4 surfaces" gap from the 2026-05-16 audit. The daemon RPC
  // handler shipped in d88b341c; this modal is the Desktop UI doorway.
  const [installModalOpen, setInstallModalOpen] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const r = await commands.getSkills();
      setSkills(r ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setSkills([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  // Debounced server-side search via daemon `skills.search` RPC. Local
  // substring filter handles snappy 1-2 char queries; longer queries
  // fan out to the daemon for richer matching.
  useEffect(() => {
    const trimmed = query.trim();
    if (trimmed.length < 3) { setServerFiltered(null); return; }
    const token = ++searchTokenRef.current;
    setSearching(true);
    const handle = setTimeout(async () => {
      try {
        const r = await commands.searchSkills(trimmed);
        if (searchTokenRef.current === token) setServerFiltered(r ?? []);
      } catch {
        if (searchTokenRef.current === token) setServerFiltered(null);
      } finally {
        if (searchTokenRef.current === token) setSearching(false);
      }
    }, 250);
    return () => clearTimeout(handle);
  }, [query]);

  const open = useCallback(async (name: string) => {
    setOpenName(name);
    setDrawerTelemetry(null);
    setDrawerTelemetryError(null);
    const local = skills.find((s) => s.name === name);
    if (local?.content) setDrawerContent(local.content);
    setDrawerLoading(true);
    try {
      const [r, telemetry] = await Promise.all([
        local?.content
          ? Promise.resolve(local.content)
          : safeInvoke<{ readonly content?: string } | string>("skills.read", { name }),
        commands.skillTelemetryCorpus(name, 10),
      ]);
      const content =
        typeof r === "string" ? r
        : (r && typeof r === "object" && "content" in r) ? (r.content ?? "")
        : "";
      setDrawerContent(content);
      setDrawerTelemetry(telemetry);
    } catch (err) {
      setDrawerTelemetryError(err instanceof Error ? err.message : String(err));
    } finally {
      setDrawerLoading(false);
    }
  }, [skills]);
  const close = useCallback(() => {
    setOpenName(null);
    setDrawerContent(null);
    setDrawerTelemetry(null);
    setDrawerTelemetryError(null);
  }, []);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (q === "") return skills;
    if (serverFiltered !== null && q.length >= 3) return serverFiltered;
    return skills.filter((s) =>
      s.name.toLowerCase().includes(q) ||
      (s.description ?? "").toLowerCase().includes(q) ||
      (s.tags ?? []).some((t) => t.toLowerCase().includes(q)),
    );
  }, [skills, query, serverFiltered]);

  return (
    <div style={{ height: "100%", display: "flex", flexDirection: "row", overflow: "hidden" }}>
      <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column" }}>
        <div style={{ padding: "16px 24px 0 24px" }}>
          <div style={{ display: "flex", gap: 8, alignItems: "stretch" }}>
            <div style={{ position: "relative", flex: 1 }}>
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search skills by name, tag, or description..."
                aria-label="Search skills"
                style={{
                  width: "100%", minHeight: 44, padding: "0 14px", borderRadius: 10,
                  background: PALETTE.surface, border: `1px solid ${PALETTE.divider}`,
                  color: PALETTE.textPrimary, fontSize: 13, outline: "none",
                }}
              />
              {searching && (
                <span aria-hidden="true" style={{
                  position: "absolute", right: 12, top: "50%", transform: "translateY(-50%)",
                  fontSize: 11, color: PALETTE.textTertiary,
                }}>searching...</span>
              )}
            </div>
            <button
              type="button"
              onClick={() => setInstallModalOpen(true)}
              aria-label="Install a new skill"
              style={{
                minHeight: 44, padding: "0 16px", borderRadius: 10, cursor: "pointer",
                background: PALETTE.accent, color: "#fff",
                border: `1px solid ${PALETTE.accent}`,
                fontSize: 13, fontWeight: 600, whiteSpace: "nowrap",
              }}
            >
              + Add Skill
            </button>
          </div>
        </div>
        {error !== null && (
          <div role="alert" style={{
            margin: "12px 24px 0", padding: 10,
            background: "rgba(255,69,58,0.08)", border: "1px solid rgba(255,69,58,0.3)",
            borderRadius: 8, color: PALETTE.danger, fontSize: 12,
          }}>
            skills.list RPC failed: {error}
          </div>
        )}
        {loading ? (
          <div style={{ padding: 32, color: PALETTE.textSecondary, fontSize: 13 }}>Loading skills...</div>
        ) : filtered.length === 0 ? (
          <div style={{ padding: 32, color: PALETTE.textSecondary, fontSize: 13 }}>
            {skills.length === 0 ? "No skills configured. See docs." : "No skills match your search."}
          </div>
        ) : (
          <div style={{
            flex: 1, overflowY: "auto", padding: "16px 24px 20px 24px",
            display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))",
            gap: 12, alignContent: "start",
          }}>
            {filtered.map((s) => (
              <Card key={s.name} skill={s} active={openName === s.name} onOpen={() => open(s.name)} />
            ))}
          </div>
        )}
      </div>
      {openName !== null && (
        <Drawer
          name={openName}
          content={drawerContent}
          telemetry={drawerTelemetry}
          telemetryError={drawerTelemetryError}
          loading={drawerLoading}
          onClose={close}
        />
      )}
      {installModalOpen && (
        <InstallSkillModal
          onClose={() => setInstallModalOpen(false)}
          onInstalled={() => {
            setInstallModalOpen(false);
            void load();
          }}
        />
      )}
    </div>
  );
}

// ── Install modal ────────────────────────────────────────────────────────
//
// Minimal one-form modal that maps Desktop input to the `skills.install`
// daemon RPC shape (SkillInstallSource + SkillInstallOptions from
// src/skills/skill-installer.ts). On success the parent SkillsTab calls
// load() so the new skill appears in the grid immediately.
function InstallSkillModal({
  onClose,
  onInstalled,
}: {
  readonly onClose: () => void;
  readonly onInstalled: () => void;
}) {
  const [kind, setKind] = useState<"git" | "local" | "https">("git");
  const [url, setUrl] = useState("");
  const [target, setTarget] = useState<"user" | "workspace">("user");
  const [force, setForce] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const submit = useCallback(async () => {
    const trimmed = url.trim();
    if (trimmed.length === 0) {
      setErrorMsg("URL or path required");
      return;
    }
    setInstalling(true);
    setErrorMsg(null);
    try {
      const result = await safeInvoke<{
        readonly success: boolean;
        readonly errors?: readonly string[];
        readonly installedPath?: string;
      }>("skills.install", {
        kind,
        url: trimmed,
        target,
        force,
      });
      if (result?.success) {
        onInstalled();
      } else {
        const errs = result?.errors ?? ["skills.install RPC returned non-success"];
        setErrorMsg(errs.join("; "));
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setInstalling(false);
    }
  }, [kind, url, target, force, onInstalled]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Install Skill"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      style={{
        position: "fixed", inset: 0, background: "rgba(0,0,0,0.5)",
        display: "flex", alignItems: "center", justifyContent: "center",
        zIndex: 1000,
      }}
    >
      <div
        style={{
          background: PALETTE.surface, color: PALETTE.textPrimary,
          border: `1px solid ${PALETTE.divider}`, borderRadius: 12,
          padding: 24, minWidth: 420, maxWidth: 560, width: "90%",
          display: "flex", flexDirection: "column", gap: 16,
        }}
      >
        <h2 style={{ margin: 0, fontSize: 16, fontWeight: 600 }}>Install Skill</h2>
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <label htmlFor="skill-install-kind" style={{ fontSize: 12, color: PALETTE.textSecondary }}>
            Source
          </label>
          <div style={{ display: "flex", gap: 8 }}>
            {(["git", "https", "local"] as const).map((k) => (
              <button
                key={k}
                type="button"
                onClick={() => setKind(k)}
                aria-pressed={kind === k}
                style={{
                  flex: 1, padding: "8px 12px", borderRadius: 8, cursor: "pointer",
                  background: kind === k ? PALETTE.accent : PALETTE.surface2,
                  color: kind === k ? "#fff" : PALETTE.textPrimary,
                  border: `1px solid ${kind === k ? PALETTE.accent : PALETTE.divider}`,
                  fontSize: 12, fontWeight: 600,
                }}
              >
                {k}
              </button>
            ))}
          </div>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <label htmlFor="skill-install-url" style={{ fontSize: 12, color: PALETTE.textSecondary }}>
            {kind === "local" ? "Filesystem path" : kind === "git" ? "Git repository URL" : "HTTPS archive URL"}
          </label>
          <input
            id="skill-install-url"
            type="text"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder={
              kind === "git" ? "https://github.com/user/skill-repo.git"
              : kind === "https" ? "https://example.com/skill.tar.gz"
              : "/path/to/skill-dir"
            }
            disabled={installing}
            autoFocus
            style={{
              width: "100%", minHeight: 38, padding: "0 12px", borderRadius: 8,
              background: PALETTE.surface2, border: `1px solid ${PALETTE.divider}`,
              color: PALETTE.textPrimary, fontSize: 13, outline: "none",
            }}
          />
        </div>
        <div style={{ display: "flex", gap: 16, alignItems: "center" }}>
          <div style={{ display: "flex", flexDirection: "column", gap: 6, flex: 1 }}>
            <label htmlFor="skill-install-target" style={{ fontSize: 12, color: PALETTE.textSecondary }}>
              Target
            </label>
            <div style={{ display: "flex", gap: 8 }}>
              {(["user", "workspace"] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setTarget(t)}
                  aria-pressed={target === t}
                  style={{
                    flex: 1, padding: "8px 12px", borderRadius: 8, cursor: "pointer",
                    background: target === t ? PALETTE.accent : PALETTE.surface2,
                    color: target === t ? "#fff" : PALETTE.textPrimary,
                    border: `1px solid ${target === t ? PALETTE.accent : PALETTE.divider}`,
                    fontSize: 12, fontWeight: 600,
                  }}
                >
                  {t}
                </button>
              ))}
            </div>
          </div>
          <label
            style={{
              display: "flex", alignItems: "center", gap: 6, fontSize: 12,
              color: PALETTE.textSecondary, cursor: "pointer", marginTop: 22,
            }}
          >
            <input
              type="checkbox"
              checked={force}
              onChange={(e) => setForce(e.target.checked)}
              disabled={installing}
            />
            <span>Force (overwrite existing)</span>
          </label>
        </div>
        {errorMsg !== null && (
          <div
            role="alert"
            style={{
              padding: 10, background: "rgba(255,69,58,0.08)",
              border: "1px solid rgba(255,69,58,0.3)", borderRadius: 8,
              color: PALETTE.danger, fontSize: 12,
            }}
          >
            {errorMsg}
          </div>
        )}
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
          <button
            type="button"
            onClick={onClose}
            disabled={installing}
            style={{
              padding: "10px 16px", borderRadius: 8, cursor: "pointer",
              background: PALETTE.surface2, color: PALETTE.textPrimary,
              border: `1px solid ${PALETTE.divider}`, fontSize: 13, fontWeight: 500,
            }}
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void submit()}
            disabled={installing || url.trim().length === 0}
            style={{
              padding: "10px 20px", borderRadius: 8,
              cursor: installing || url.trim().length === 0 ? "not-allowed" : "pointer",
              opacity: installing || url.trim().length === 0 ? 0.6 : 1,
              background: PALETTE.accent, color: "#fff",
              border: `1px solid ${PALETTE.accent}`, fontSize: 13, fontWeight: 600,
            }}
          >
            {installing ? "Installing…" : "Install"}
          </button>
        </div>
      </div>
    </div>
  );
}

function Card({ skill, active, onOpen }: { readonly skill: Skill; readonly active: boolean; readonly onOpen: () => void }) {
  return (
    <button onClick={onOpen} aria-pressed={active} style={{
      textAlign: "left", cursor: "pointer", padding: 14, borderRadius: "var(--radius-lg)",
      background: active ? PALETTE.surface2 : PALETTE.surface,
      border: `1px solid ${active ? PALETTE.accent : PALETTE.divider}`,
      display: "flex", flexDirection: "column", gap: 8,
      color: PALETTE.textPrimary, minHeight: 120,
    }}>
      <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 8 }}>
        <span style={{ fontSize: 14, fontWeight: 600, color: PALETTE.textPrimary, wordBreak: "break-word" }}>{skill.name}</span>
        <span style={{
          fontSize: 10, fontWeight: 600, padding: "2px 8px", borderRadius: "var(--radius-sm)", flexShrink: 0,
          background: skill.available === false ? PALETTE.surface2 : "rgba(48, 209, 88, 0.15)",
          color: skill.available === false ? PALETTE.textSecondary : PALETTE.green,
        }}>{skill.available === false ? "Unavailable" : "Available"}</span>
      </div>
      {skill.description && (
        <p style={{
          fontSize: 12, color: PALETTE.textSecondary, margin: 0,
          display: "-webkit-box", WebkitLineClamp: 3, WebkitBoxOrient: "vertical", overflow: "hidden",
        }}>{skill.description}</p>
      )}
      {((skill.tags ?? []).length > 0 || skill.category) && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 4, marginTop: "auto" }}>
          {skill.category && <Tag label={skill.category} />}
          {(skill.tags ?? []).slice(0, 4).map((t) => <Tag key={t} label={t} />)}
        </div>
      )}
    </button>
  );
}

function Tag({ label }: { readonly label: string }) {
  return (
    <span style={{
      fontSize: 10, padding: "2px 8px", borderRadius: "var(--radius-sm)",
      background: PALETTE.surface2, color: PALETTE.textSecondary, fontWeight: 500,
    }}>{label}</span>
  );
}

function Drawer({ name, content, telemetry, telemetryError, loading, onClose }: {
  readonly name: string;
  readonly content: string | null;
  readonly telemetry: SkillTelemetryCorpus | null;
  readonly telemetryError: string | null;
  readonly loading: boolean;
  readonly onClose: () => void;
}) {
  return (
    <aside aria-label={`Skill: ${name}`} style={{
      width: 420, maxWidth: "50%", flexShrink: 0, height: "100%",
      background: PALETTE.surface, borderLeft: `1px solid ${PALETTE.divider}`,
      display: "flex", flexDirection: "column",
    }}>
      <header style={{
        padding: "16px 20px", borderBottom: `1px solid ${PALETTE.divider}`,
        display: "flex", alignItems: "center", justifyContent: "space-between",
      }}>
        <h3 style={{
          margin: 0, fontSize: 15, fontWeight: 600, color: PALETTE.textPrimary,
          overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
        }}>{name}</h3>
        <button onClick={onClose} aria-label="Close skill reader" style={{
          minHeight: 44, minWidth: 44, background: "transparent", border: "none",
          color: PALETTE.textSecondary, fontSize: 18, cursor: "pointer",
        }}>{"\u2715"}</button>
      </header>
      <div style={{
        flex: 1, overflowY: "auto", padding: "16px 20px",
        fontSize: 13, lineHeight: 1.6, color: PALETTE.textPrimary,
      }}>
        {loading
          ? <span style={{ color: PALETTE.textSecondary }}>Loading...</span>
          : (content === null || content === "")
            ? <span style={{ color: PALETTE.textSecondary }}>No content available.</span>
            : <MiniMd source={content} />}
        <TelemetryPanel telemetry={telemetry} error={telemetryError} />
      </div>
    </aside>
  );
}

function TelemetryPanel({
  telemetry,
  error,
}: {
  readonly telemetry: SkillTelemetryCorpus | null;
  readonly error: string | null;
}) {
  if (error !== null) {
    return (
      <section style={{ marginTop: 20, padding: 12, borderRadius: 10, border: `1px solid ${PALETTE.danger}`, background: "rgba(255,69,58,0.08)", color: PALETTE.danger }}>
        <h4 style={{ margin: "0 0 6px", fontSize: 12, fontWeight: 700 }}>Telemetry corpus unavailable</h4>
        <p style={{ margin: 0, fontSize: 12 }}>{error}</p>
      </section>
    );
  }
  if (telemetry === null) return null;
  const positiveCount = telemetry.positives.length;
  const negativeCount = telemetry.negatives.length;
  return (
    <section style={{ marginTop: 20, paddingTop: 16, borderTop: `1px solid ${PALETTE.divider}` }}>
      <h4 style={{ margin: "0 0 8px", fontSize: 12, fontWeight: 700, color: PALETTE.textPrimary }}>
        Activation telemetry
      </h4>
      <p style={{ margin: "0 0 10px", fontSize: 12, color: PALETTE.textSecondary }}>
        {positiveCount} positive prompts, {negativeCount} negative prompts, {telemetry.skipped} skipped log lines.
      </p>
      <TelemetryExamples title="Positive triggers" examples={telemetry.positives} />
      <TelemetryExamples title="Near misses / negatives" examples={telemetry.negatives} />
      {telemetry.path && (
        <p style={{ margin: "10px 0 0", fontSize: 11, color: PALETTE.textTertiary, wordBreak: "break-all" }}>
          Source: {telemetry.path}
        </p>
      )}
    </section>
  );
}

function TelemetryExamples({ title, examples }: { readonly title: string; readonly examples: readonly string[] }) {
  if (examples.length === 0) return null;
  return (
    <div style={{ marginTop: 10 }}>
      <div style={{ fontSize: 11, fontWeight: 700, color: PALETTE.textSecondary, marginBottom: 6 }}>{title}</div>
      <ul style={{ margin: 0, paddingLeft: 18, display: "flex", flexDirection: "column", gap: 4 }}>
        {examples.slice(0, 4).map((example, index) => (
          <li key={`${title}-${index}`} style={{ fontSize: 12, color: PALETTE.textSecondary }}>
            {example.length > 140 ? `${example.slice(0, 137)}...` : example}
          </li>
        ))}
      </ul>
    </div>
  );
}

// Minimal markdown: renders **bold** and `code`; relies on whitespace-pre-wrap for line breaks.
const BOLD_RE = /\*\*([^*]+)\*\*/g;
const CODE_RE = /`([^`]+)`/g;

function MiniMd({ source }: { readonly source: string }) {
  const parts = useMemo(() => render(source), [source]);
  return <div style={{ whiteSpace: "pre-wrap", wordBreak: "break-word" }}>{parts}</div>;
}

function render(src: string): readonly JSX.Element[] {
  const codeSegs = splitBy(src, CODE_RE);
  const out: JSX.Element[] = [];
  codeSegs.forEach((seg, i) => {
    if (seg.m) {
      out.push(
        <code key={`c${i}`} style={{
          background: PALETTE.bg, padding: "1px 6px", borderRadius: "var(--radius-xs)",
          fontSize: 12, fontFamily: "ui-monospace, monospace", color: PALETTE.accent,
        }}>{seg.t}</code>,
      );
    } else {
      const boldSegs = splitBy(seg.t, BOLD_RE);
      boldSegs.forEach((b, j) => {
        if (b.m) {
          out.push(<strong key={`b${i}-${j}`} style={{ fontWeight: 700, color: PALETTE.textPrimary }}>{b.t}</strong>);
        } else {
          out.push(<span key={`t${i}-${j}`}>{b.t}</span>);
        }
      });
    }
  });
  return out;
}

interface Seg { readonly t: string; readonly m: boolean }

function splitBy(input: string, re: RegExp): readonly Seg[] {
  const out: Seg[] = [];
  const pat = new RegExp(re.source, re.flags);
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = pat.exec(input)) !== null) {
    if (match.index > last) out.push({ t: input.slice(last, match.index), m: false });
    const captured = match[1];
    if (captured !== undefined) out.push({ t: captured, m: true });
    last = match.index + match[0].length;
    if (match[0].length === 0) pat.lastIndex += 1;
  }
  if (last < input.length) out.push({ t: input.slice(last), m: false });
  return out;
}
