import type { AudioClip, AudioTrack } from "@ableton-extensions/sdk";

export const EPS = 1e-6;
export const DUAL_MONO_TOLERANCE = 1e-4;
export const FADE_OUT_MS = 3;
export const SNARE_GHOST_GAIN_DB = -9;
export const HAT_DUCK_KICK_DB = -5;
export const HAT_DUCK_SNARE_DB = -3;
export const ASSIGNMENT_MEMORY_TTL_MS = 60 * 60 * 1000;
export const MAX_REMEMBERED_KEYS = 200;
export const BACKUP_CLIP_PREFIX = "[BAK] ";

export const TOTAL_BARS = 16 as const;
export const FILL_BAR_INDEX = 15 as const;

export const DIALOG_WIDTH = 560;
export const DIALOG_HEIGHT = 580;
export const ERROR_DIALOG_WIDTH = 380;
export const ERROR_DIALOG_HEIGHT = 210;

export const PALETTE_COLORS = [
  0x59b4d9,
  0xe38b56,
  0x6fc98b,
  0xc97ae3,
  0xe3c256,
  0x568fe3,
  0xe36b7f,
  0x56d9b8,
  0xa4d956,
  0x9a82e3,
  0xe37a56,
  0x56c7e3,
];

export const ALL_ROLES = [
  "Kick",
  "Snare",
  "Snare Ghost",
  "Hat",
  "Hat Add",
  "Ride",
  "Crash",
  "Tom",
  "Tom Add",
] as const;

export const ALL_STYLES = [
  "ROLLING",
  "STANDARD",
  "STRAIGHT",
  "STEPPER",
  "NEURO",
  "JUNGLE",
  "HALFTIME",
  "DEEP MINIMAL",
] as const;

export const ALL_FILL_VARIATIONS = [1, 2, 3, 4, 5, 6, 7, 8] as const;

export const ROLE_DONT_USE = "DON'T USE" as const;

export type DrumRole = (typeof ALL_ROLES)[number];
export type TrackRoleAssignment = DrumRole | typeof ROLE_DONT_USE;
export type StyleName = (typeof ALL_STYLES)[number];
export type FillVariation = (typeof ALL_FILL_VARIATIONS)[number];

export interface DecodedAudio {
  sampleRate: number;
  numChannels: number;
  frames: number;
  durationSec: number;
  peakAmplitude: number;
  samples: Float32Array;
}

export interface SourceTrackInfo {
  index: number;
  track: AudioTrack<"1.0.0">;
  clip: AudioClip<"1.0.0">;
  trackName: string;
  clipName: string;
  baseClipName: string;
  fileBaseName: string;
  filePath: string;
  sourceBarLabel: string;
  isFromBackup: boolean;
  suggestedRole: TrackRoleAssignment;
}

export interface DialogConfig {
  style: StyleName;
  fillVariation: FillVariation;
  scToHat: boolean;
  scToHatAdd: boolean;
  scFromKick: boolean;
  scFromSnare: boolean;
  assignments: TrackRoleAssignment[];
}

export interface RememberedAssignmentEntry {
  role: TrackRoleAssignment;
  updatedAt: number;
}

export interface RememberedUiState {
  updatedAt: number;
  style: StyleName;
  fillVariation: FillVariation;
  scToHat: boolean;
  scToHatAdd: boolean;
  scFromKick: boolean;
  scFromSnare: boolean;
  byKey: Record<string, RememberedAssignmentEntry>;
}

export interface PatternEvent {
  startTime: number;
  gainDb: number;
  forceCutAt?: number;
}

export interface ResolvedClipPlacement {
  startTime: number;
  duration: number;
  filePath: string;
  name: string;
}
