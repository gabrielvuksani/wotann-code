/**
 * SettingsAdvancedSection — V9 R-05 Settings entry point that hosts
 * the PatronSummoningButton.
 *
 * The existing `AdvancedSection` inside `SettingsView.tsx` is the
 * canonical Advanced settings panel and is owned by another agent
 * (it covers Engine controls, Diagnostics, Model Updates, etc.).
 * This file is the dedicated host for the new R-05 entry point so
 * the producer-consumer wire is grep-able from a single filename:
 *
 *   - Producer: PatronSummoningButton (this component renders it)
 *   - Consumer: App.tsx's `wotann:open-patron` window listener
 *
 * The component renders a single labelled subsection — "Onboarding"
 * — with a short helper sentence and the Choose-Patron button.
 * Imported from anywhere the Settings UX wants to surface the entry
 * point (the Advanced section is the default, but Onboarding /
 * General are equally valid hosts).
 *
 * USAGE
 * ─────
 *
 *     import { SettingsAdvancedSection } from "./SettingsAdvancedSection";
 *
 *     return (
 *       <div>
 *         {/* ...existing Advanced section content... *\/}
 *         <SettingsAdvancedSection />
 *       </div>
 *     );
 *
 * QUALITY BARS
 * ────────────
 *  - QB #6 honest stubs: when the button's onClick hits an
 *    environment without `window`, the panel still renders — the
 *    button is the one that no-ops the dispatch (see
 *    PatronSummoningButton.tsx).
 *  - QB #11 sibling-site safety: this is the SOLE Settings host
 *    for the PatronSummoningButton. If a future Settings UX wants
 *    the button in a different section, prefer importing this
 *    panel rather than re-rendering the button in two places —
 *    keeps the producer count at exactly one Settings home.
 */

import { type CSSProperties, type JSX } from "react";
import { PatronSummoningButton } from "../onboarding/PatronSummoningButton";
import styles from "./SettingsView.module.css";

// ── Public types ────────────────────────────────────────────

export interface SettingsAdvancedSectionProps {
  /**
   * Optional className merged onto the section root. Lets the
   * Settings panel apply its own card / border styling without the
   * section shipping with opinionated chrome.
   */
  readonly className?: string;
  /**
   * Optional inline style merged onto the section root.
   */
  readonly style?: CSSProperties;
}

// ── Component ───────────────────────────────────────────────

/**
 * Self-contained Settings sub-section that surfaces the
 * Choose-Patron entry point.
 *
 * Lane P2 polish: composes against the shared SettingsView.module.css
 * primitives so the section header, description, and spacing rhythm
 * match every other Settings subpage.
 */
export function SettingsAdvancedSection(
  props: SettingsAdvancedSectionProps = {},
): JSX.Element {
  const { className, style } = props;
  const sectionClassName = className ? `${styles.section} ${className}` : styles.section;
  return (
    <section
      className={sectionClassName}
      style={style}
      aria-labelledby="settings-onboarding-heading"
      data-wotann-section="settings-advanced-onboarding"
    >
      <header className={styles.sectionHeader}>
        <h3 id="settings-onboarding-heading" className={styles.sectionTitle}>
          Onboarding
        </h3>
        <p className={styles.sectionDescription}>
          Choose or change your patron. Each patron shapes the default vibe of WOTANN's responses across every surface.
        </p>
      </header>
      <div className={styles.actionRow}>
        <PatronSummoningButton label="Choose patron" />
      </div>
    </section>
  );
}
