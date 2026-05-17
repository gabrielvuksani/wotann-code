/**
 * Barrel exports for the EpisodesPanel module.
 *
 * Lazy-import safe — every export is a value re-export (no type-only
 * dependencies that would force the module graph to load unrelated code).
 */

export { EpisodesPanel } from "./EpisodesPanel";
export { EpisodeDetail } from "./EpisodeDetail";
export type { EpisodeSummaryDto } from "./EpisodesPanel";
export type { EpisodeDto, EpisodeEventDto } from "./EpisodeDetail";
