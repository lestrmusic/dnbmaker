import * as fs from "node:fs/promises";
import * as path from "node:path";
import {
  AudioClip,
  AudioTrack,
  DataModelObject,
  initialize,
  type ActivationContext,
  type ArrangementSelection,
  type ExtensionContext,
  type WarpMode,
} from "@ableton-extensions/sdk";

const EPS = 1e-6;
const HIT_MATCH_TOLERANCE = 0.015;
const DUAL_MONO_TOLERANCE = 1e-4;
const FADE_OUT_MS = 3;
const SNARE_GHOST_GAIN_DB = -9;
const HAT_DUCK_KICK_DB = -5;
const HAT_DUCK_SNARE_DB = -3;
const ASSIGNMENT_MEMORY_TTL_MS = 10 * 60 * 1000;

const DIALOG_WIDTH = 520;
const DIALOG_HEIGHT = 590;
const ERROR_DIALOG_WIDTH = 380;
const ERROR_DIALOG_HEIGHT = 210;

const PALETTE_COLORS = [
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

const ALL_ROLES = [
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

type DrumRole = (typeof ALL_ROLES)[number];
type TrackRoleAssignment = DrumRole | "Ignore";
type StyleName = "ROLLING" | "STANDARD" | "STRAIGHT";
type FillVariation = 1 | 2 | 3;

interface SourceTrackInfo {
  index: number;
  track: AudioTrack<"1.0.0">;
  clip: AudioClip<"1.0.0">;
  trackName: string;
  clipName: string;
  fileBaseName: string;
  filePath: string;
  suggestedRole: TrackRoleAssignment;
}

interface DialogConfig {
  style: StyleName;
  bars: 8 | 16;
  fillBar8: boolean;
  fillBar16: boolean;
  fillVariation: FillVariation;
  scKick: boolean;
  scSnare: boolean;
  assignments: TrackRoleAssignment[];
}

interface RememberedAssignmentEntry {
  role: TrackRoleAssignment;
  updatedAt: number;
}

interface RememberedUiState {
  updatedAt: number;
  style: StyleName;
  bars: 8 | 16;
  fillBar8: boolean;
  fillBar16: boolean;
  fillVariation: FillVariation;
  scKick: boolean;
  scSnare: boolean;
  byKey: Record<string, RememberedAssignmentEntry>;
}

interface PatternEvent {
  startTime: number;
  gainDb: number;
  forceCutAt?: number;
}

interface ResolvedClipPlacement {
  startTime: number;
  duration: number;
  filePath: string;
  isWarped: boolean;
  warpMode: WarpMode;
  name: string;
}

let inMemoryState: RememberedUiState | null = null;

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function sanitizeFileName(name: string): string {
  const cleaned = name.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").trim();
  return cleaned.length > 0 ? cleaned.slice(0, 50) : "sample";
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function getSourceKeys(trackName: string, clipName: string, filePath: string): string[] {
  const keys: string[] = [];
  if (filePath) {
    keys.push(`file:${filePath.toLowerCase()}|track:${trackName.trim().toLowerCase()}`);
    keys.push(`file:${filePath.toLowerCase()}`);
  }
  keys.push(`track:${trackName.trim().toLowerCase()}|clip:${clipName.trim().toLowerCase()}`);
  keys.push(`track:${trackName.trim().toLowerCase()}`);
  return keys;
}

function getStateFilePath(context: ExtensionContext<"1.0.0">): string | null {
  const dir = context.environment.storageDirectory ?? context.environment.tempDirectory;
  if (!dir) return null;
  return path.join(dir, "dnbmaker_state_v1.json");
}

async function loadRememberedState(
  context: ExtensionContext<"1.0.0">,
): Promise<RememberedUiState | null> {
  const now = Date.now();
  if (inMemoryState && now - inMemoryState.updatedAt <= ASSIGNMENT_MEMORY_TTL_MS) {
    return inMemoryState;
  }

  const statePath = getStateFilePath(context);
  if (!statePath) return null;

  try {
    const raw = await fs.readFile(statePath, "utf8");
    const parsed = JSON.parse(raw) as RememberedUiState;
    if (!parsed || typeof parsed !== "object" || typeof parsed.updatedAt !== "number") {
      return null;
    }
    if (now - parsed.updatedAt > ASSIGNMENT_MEMORY_TTL_MS) {
      return null;
    }
    inMemoryState = parsed;
    return parsed;
  } catch {
    return null;
  }
}

async function saveRememberedState(
  context: ExtensionContext<"1.0.0">,
  sources: SourceTrackInfo[],
  config: DialogConfig,
): Promise<void> {
  const now = Date.now();
  const prev = await loadRememberedState(context);
  const byKey: Record<string, RememberedAssignmentEntry> = {};

  if (prev && prev.byKey) {
    for (const [k, entry] of Object.entries(prev.byKey)) {
      if (entry && now - entry.updatedAt <= ASSIGNMENT_MEMORY_TTL_MS) {
        byKey[k] = entry;
      }
    }
  }

  for (let i = 0; i < sources.length; i++) {
    const src = sources[i]!;
    const role = config.assignments[i];
    if (!role) continue;
    const keys = getSourceKeys(src.trackName, src.clipName, src.filePath);
    for (const key of keys) {
      byKey[key] = { role, updatedAt: now };
    }
  }

  const nextState: RememberedUiState = {
    updatedAt: now,
    style: config.style,
    bars: config.bars,
    fillBar8: config.fillBar8,
    fillBar16: config.fillBar16,
    fillVariation: config.fillVariation,
    scKick: config.scKick,
    scSnare: config.scSnare,
    byKey,
  };

  inMemoryState = nextState;

  const statePath = getStateFilePath(context);
  if (!statePath) return;

  try {
    await fs.mkdir(path.dirname(statePath), { recursive: true });
    await fs.writeFile(statePath, JSON.stringify(nextState), "utf8");
  } catch {
    // Keep in-memory state if disk write is unavailable
  }
}

function lookupRememberedRole(
  state: RememberedUiState | null,
  trackName: string,
  clipName: string,
  filePath: string,
): TrackRoleAssignment | null {
  if (!state || !state.byKey) return null;
  const now = Date.now();
  if (now - state.updatedAt > ASSIGNMENT_MEMORY_TTL_MS) return null;

  const validRoles = new Set<string>([...ALL_ROLES, "Ignore"]);
  const keys = getSourceKeys(trackName, clipName, filePath);
  for (const key of keys) {
    const entry = state.byKey[key];
    if (
      entry &&
      now - entry.updatedAt <= ASSIGNMENT_MEMORY_TTL_MS &&
      validRoles.has(entry.role)
    ) {
      return entry.role;
    }
  }
  return null;
}

function normalizeSearchTokens(text: string): { normalized: string; tokens: string[] } {
  const normalized = text
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .replace(/[^a-zа-яё0-9]+/g, " ")
    .replace(/([a-zа-яё])(\d)/g, "$1 $2")
    .replace(/(\d)([a-zа-яё])/g, "$1 $2")
    .trim();

  const tokens = normalized.length > 0 ? normalized.split(/\s+/) : [];
  return { normalized, tokens };
}

function detectRoleFromText(
  trackName: string,
  clipName: string,
  fileBaseName: string,
  usedRoles: Set<DrumRole>,
): TrackRoleAssignment {
  const combinedRaw = `${trackName} ${clipName} ${fileBaseName}`;
  const { normalized, tokens } = normalizeSearchTokens(combinedRaw);
  const tokenSet = new Set(tokens);

  const hasToken = (...candidates: string[]): boolean =>
    candidates.some((c) => tokenSet.has(c));
  const hasSubstr = (...candidates: string[]): boolean =>
    candidates.some((c) => normalized.includes(c));

  const tryPick = (primary: DrumRole, secondary?: DrumRole): DrumRole => {
    if (!usedRoles.has(primary)) {
      usedRoles.add(primary);
      return primary;
    }
    if (secondary && !usedRoles.has(secondary)) {
      usedRoles.add(secondary);
      return secondary;
    }
    return primary;
  };

  if (hasToken("ghost", "ghosts") || hasSubstr("snare ghost", "ghost snare")) {
    return tryPick("Snare Ghost");
  }

  if (
    hasSubstr("hat add", "hihat add", "hi hat add", "open hat", "open hihat", "open hi hat") ||
    (hasToken("hat", "hats", "hihat", "hh") && hasToken("add", "open", "oh", "2")) ||
    hasToken("openhat", "oh")
  ) {
    return tryPick("Hat Add");
  }

  if (
    hasSubstr("tom add", "perc", "fill") ||
    (hasToken("tom", "toms") && hasToken("add", "2", "low", "high", "hi")) ||
    hasToken("percussion", "bongo", "conga", "rim", "rimshot")
  ) {
    return tryPick("Tom Add", "Tom");
  }

  if (
    hasToken("kick", "kicks", "kik", "bd", "kickdrum", "bassdrum") ||
    hasSubstr("bass drum", "kick")
  ) {
    return tryPick("Kick");
  }

  if (
    hasToken("snare", "snares", "snr", "sd", "clap", "claps") ||
    hasSubstr("snare")
  ) {
    return tryPick("Snare", "Snare Ghost");
  }

  if (
    hasToken("hat", "hats", "hihat", "hihats", "hh", "ch", "closedhat") ||
    hasSubstr("hi hat", "hihat", "hat")
  ) {
    return tryPick("Hat", "Hat Add");
  }

  if (hasToken("ride", "rides") || hasSubstr("ride")) {
    return tryPick("Ride");
  }

  if (hasToken("crash", "crashes", "cymbal", "cymbals") || hasSubstr("crash", "cymbal")) {
    return tryPick("Crash");
  }

  if (hasToken("tom", "toms") || hasSubstr("tom")) {
    return tryPick("Tom", "Tom Add");
  }

  return "Ignore";
}

function getFillEventsForBar(
  variation: FillVariation,
  fillBarIndex: number,
  role: "Tom" | "Tom Add",
): number[] {
  const out: number[] = [];
  const barStart = fillBarIndex * 4;

  if (variation === 1) {
    if (role === "Tom Add") {
      out.push(barStart + 2.0, barStart + 2.25, barStart + 2.5, barStart + 3.5);
    } else {
      out.push(barStart + 2.5, barStart + 3.0, barStart + 3.75);
    }
  } else if (variation === 2) {
    if (fillBarIndex > 0) {
      const prevBarStart = (fillBarIndex - 1) * 4;
      if (role === "Tom Add") {
        out.push(
          prevBarStart + 0.0,
          prevBarStart + 0.5,
          prevBarStart + 0.75,
          prevBarStart + 1.0,
          prevBarStart + 1.5,
          prevBarStart + 1.75,
        );
      } else {
        out.push(
          prevBarStart + 2.0,
          prevBarStart + 2.5,
          prevBarStart + 2.75,
          prevBarStart + 3.0,
          prevBarStart + 3.5,
          prevBarStart + 3.75,
        );
      }
    }
    if (role === "Tom Add") {
      out.push(barStart + 0.5);
    } else {
      out.push(barStart + 1.5, barStart + 2.5, barStart + 3.25);
    }
  } else {
    if (role === "Tom Add") {
      out.push(barStart + 0.0, barStart + 0.5, barStart + 2.0, barStart + 3.0);
    } else {
      out.push(barStart + 1.0, barStart + 1.5, barStart + 2.5, barStart + 3.25);
    }
  }

  return out;
}

function buildRolePattern(
  style: StyleName,
  totalBars: 8 | 16,
  fillBars: Set<number>,
  fillVariation: FillVariation,
  role: DrumRole,
  kickTimes: number[],
  snareTimes: number[],
  scKick: boolean,
  scSnare: boolean,
): PatternEvent[] {
  const halfBars = totalBars / 2;
  const times: number[] = [];

  if (role === "Kick") {
    for (let b = 0; b < totalBars; b++) {
      const barStart = b * 4;
      if (style === "ROLLING") {
        const m = b % 4;
        if (m === 0) {
          times.push(barStart + 0.0, barStart + 0.5, barStart + 2.5);
        } else if (m === 1) {
          times.push(barStart + 0.0);
        } else {
          times.push(barStart + 0.0, barStart + 2.5);
        }
      } else if (style === "STANDARD") {
        times.push(barStart + 0.0, barStart + 2.5);
        if (b % 8 === 7) {
          times.push(barStart + 3.5);
        }
      } else {
        times.push(barStart + 0.0);
        if (b === halfBars - 1) {
          times.push(barStart + 3.5);
        }
      }
    }
  } else if (role === "Snare") {
    for (let b = 0; b < totalBars; b++) {
      const barStart = b * 4;
      if (style === "STRAIGHT" && fillBars.has(b)) {
        times.push(barStart + 1.0);
      } else {
        times.push(barStart + 1.0, barStart + 3.0);
      }
    }
  } else if (role === "Snare Ghost") {
    if (style === "ROLLING") {
      for (let b = 0; b < totalBars; b++) {
        if (b % 4 === 2) {
          const barStart = b * 4;
          times.push(barStart + 0.75, barStart + 1.75, barStart + 2.25);
        }
      }
    } else if (style === "STANDARD") {
      for (let b = 0; b < totalBars; b++) {
        if (b % 4 === 3) {
          const barStart = b * 4;
          times.push(barStart + 2.25, barStart + 3.5, barStart + 3.75);
        }
      }
    }
  } else if (role === "Hat") {
    if (style === "ROLLING" || style === "STANDARD") {
      for (let b = 0; b < totalBars; b++) {
        const barStart = b * 4;
        times.push(barStart + 0.0, barStart + 1.0, barStart + 2.0, barStart + 3.0);
      }
    }
  } else if (role === "Hat Add") {
    for (let b = 0; b < totalBars; b++) {
      const barStart = b * 4;
      if (style === "ROLLING" || style === "STANDARD") {
        times.push(
          barStart + 0.0,
          barStart + 0.5,
          barStart + 1.0,
          barStart + 1.5,
          barStart + 2.0,
          barStart + 2.5,
          barStart + 3.0,
          barStart + 3.5,
        );
      } else {
        times.push(barStart + 0.0, barStart + 2.0);
        if (fillBars.has(b)) {
          times.push(barStart + 3.0);
        }
      }
    }
  } else if (role === "Crash") {
    const offset = style === "ROLLING" ? 2.0 : 0.0;
    times.push(offset, halfBars * 4 + offset);
  } else if (role === "Ride") {
    for (let b = halfBars; b < totalBars; b++) {
      const barStart = b * 4;
      times.push(barStart + 0.0);
      const cutSecondHalf = style !== "STRAIGHT" && fillBars.has(b);
      if (!cutSecondHalf) {
        times.push(barStart + 2.0);
      }
    }
  } else if (role === "Tom" || role === "Tom Add") {
    const sortedFillBars = Array.from(fillBars).sort((a, b) => a - b);
    for (const fb of sortedFillBars) {
      times.push(...getFillEventsForBar(fillVariation, fb, role));
    }
  }

  const uniqueTimes: number[] = [];
  times.sort((a, b) => a - b);
  for (const t of times) {
    if (
      t >= 0 &&
      t < totalBars * 4 - EPS &&
      (uniqueTimes.length === 0 || t - uniqueTimes[uniqueTimes.length - 1]! > EPS)
    ) {
      uniqueTimes.push(t);
    }
  }

  return uniqueTimes.map((startTime) => {
    let gainDb = 0;

    if (role === "Snare Ghost") {
      gainDb = SNARE_GHOST_GAIN_DB;
    } else if (role === "Hat" && (scKick || scSnare)) {
      const hitsKick =
        scKick && kickTimes.some((kt) => Math.abs(kt - startTime) <= HIT_MATCH_TOLERANCE);
      const hitsSnare =
        scSnare && snareTimes.some((st) => Math.abs(st - startTime) <= HIT_MATCH_TOLERANCE);

      if (hitsKick && hitsSnare) {
        gainDb = Math.min(HAT_DUCK_KICK_DB, HAT_DUCK_SNARE_DB);
      } else if (hitsKick) {
        gainDb = HAT_DUCK_KICK_DB;
      } else if (hitsSnare) {
        gainDb = HAT_DUCK_SNARE_DB;
      }
    }

    let forceCutAt: number | undefined;
    if (role === "Ride" && style !== "STRAIGHT") {
      const barIdx = Math.floor(startTime / 4);
      if (fillBars.has(barIdx)) {
        forceCutAt = barIdx * 4 + 2.0;
      }
    }

    return { startTime, gainDb, forceCutAt };
  });
}

function buildDialogUrl(
  sources: SourceTrackInfo[],
  savedState: RememberedUiState | null,
): string {
  const hasSources = sources.length > 0;
  const initialStyle: StyleName = savedState?.style ?? "ROLLING";
  const initialBars: 8 | 16 = savedState?.bars ?? 16;
  const initialFill8: boolean = savedState ? savedState.fillBar8 : false;
  const initialFill16: boolean = savedState ? savedState.fillBar16 : true;
  const initialFillVar: FillVariation = savedState?.fillVariation ?? 1;
  const initialScKick: boolean = savedState ? savedState.scKick : true;
  const initialScSnare: boolean = savedState ? savedState.scSnare : true;

  const roleOptionsHtml = (selected: TrackRoleAssignment): string => {
    const allChoices: TrackRoleAssignment[] = [...ALL_ROLES, "Ignore"];
    return allChoices
      .map(
        (role) =>
          `<option value="${escapeHtml(role)}"${role === selected ? " selected" : ""}>${escapeHtml(role)}</option>`,
      )
      .join("");
  };

  const trackRowsHtml = hasSources
    ? sources
        .map(
          (src) => `
          <div class="track-row">
            <div class="track-info">
              <div class="track-name" title="${escapeHtml(src.trackName)}">${escapeHtml(src.trackName)}</div>
              <div class="clip-name" title="${escapeHtml(src.clipName || src.fileBaseName)}">${escapeHtml(src.clipName || src.fileBaseName || "Audio Clip")}</div>
            </div>
            <select class="role-select" data-track-idx="${src.index}">
              ${roleOptionsHtml(src.suggestedRole)}
            </select>
          </div>`,
        )
        .join("")
    : `<div class="empty-tracks">Select at least one Audio Track containing an active one-shot clip.</div>`;

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>dnbmaker</title>
<style>
  * {
    box-sizing: border-box;
    margin: 0;
    padding: 0;
    user-select: none;
    -webkit-user-select: none;
  }

  html, body {
    width: 100%;
    height: 100%;
    overflow: hidden;
    background: #2c353c;
    color: #e6edf2;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    font-size: 13px;
  }

  .app {
    display: flex;
    flex-direction: column;
    height: 100%;
  }

  .topbar {
    height: 34px;
    background: #232b31;
    border-bottom: 1px solid #3b464f;
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }

  .topbar-title {
    font-size: 14px;
    font-weight: 600;
    letter-spacing: 0.5px;
    color: #ecf2f6;
  }

  .content {
    flex: 1;
    padding: 10px 15px 10px 15px;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    gap: 9px;
    min-height: 0;
  }

  .top-controls {
    display: grid;
    grid-template-columns: 1.55fr 1fr;
    gap: 10px;
  }

  fieldset.group {
    border: 1px solid #7d8991;
    border-radius: 6px;
    padding: 7px 10px 9px 10px;
    min-width: 0;
  }

  fieldset.group legend {
    margin: 0 auto;
    padding: 0 7px;
    text-align: center;
    font-size: 11.5px;
    color: #dce4ea;
    letter-spacing: 0.25px;
  }

  .pill-row {
    display: flex;
    gap: 6px;
  }

  .pill-btn {
    flex: 1;
    height: 27px;
    border-radius: 4px;
    border: 1px solid #7d8991;
    background: #252d33;
    color: #cfd8df;
    font-size: 11.5px;
    font-weight: 600;
    letter-spacing: 0.2px;
    cursor: pointer;
    transition: background 0.12s ease, border-color 0.12s ease, color 0.12s ease;
  }

  .pill-btn:hover {
    background: #313c45;
  }

  .pill-btn.active {
    background: #2f4450;
    border-color: #59b4d9;
    color: #ffffff;
  }

  .tracks-fieldset {
    flex: 1;
    display: flex;
    flex-direction: column;
    min-height: 150px;
    max-height: 235px;
  }

  .tracks-list {
    flex: 1;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 5px;
    padding-right: 3px;
  }

  .tracks-list::-webkit-scrollbar {
    width: 6px;
  }

  .tracks-list::-webkit-scrollbar-track {
    background: #232b31;
    border-radius: 3px;
  }

  .tracks-list::-webkit-scrollbar-thumb {
    background: #5c6a75;
    border-radius: 3px;
  }

  .track-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 5px 8px;
    border-radius: 5px;
    background: #252d33;
    border: 1px solid #3c4750;
  }

  .track-info {
    min-width: 0;
    flex: 1;
  }

  .track-name {
    font-size: 12.2px;
    font-weight: 600;
    color: #e6edf2;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .clip-name {
    font-size: 10.8px;
    color: #96a3ac;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .role-select {
    width: 132px;
    height: 26px;
    border-radius: 4px;
    border: 1px solid #7d8991;
    background: #1f262c;
    color: #eef3f7;
    font-family: inherit;
    font-size: 12px;
    padding: 0 6px;
    outline: none;
    cursor: pointer;
    flex-shrink: 0;
  }

  .role-select:focus {
    border-color: #59b4d9;
  }

  .empty-tracks {
    margin: auto;
    text-align: center;
    font-size: 12.2px;
    color: #e3b256;
    padding: 16px 8px;
  }

  .bottom-controls {
    display: grid;
    grid-template-columns: 1.35fr 1fr;
    gap: 10px;
  }

  .check-list {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .check-row {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 3px 5px;
    border-radius: 4px;
    cursor: pointer;
    transition: background 0.12s ease, opacity 0.12s ease;
  }

  .check-row:hover:not(.disabled) {
    background: rgba(255, 255, 255, 0.05);
  }

  .check-row.disabled {
    opacity: 0.4;
    cursor: default;
  }

  .checkbox {
    width: 16px;
    height: 16px;
    border: 1.5px solid #8a969e;
    border-radius: 4px;
    background: #252d33;
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    transition: border-color 0.12s ease, background 0.12s ease;
  }

  .checkbox svg {
    width: 10px;
    height: 10px;
    opacity: 0;
    stroke: #1b2227;
    stroke-width: 2.8;
    stroke-linecap: round;
    stroke-linejoin: round;
    fill: none;
  }

  .check-row.checked .checkbox {
    background: #59b4d9;
    border-color: #59b4d9;
  }

  .check-row.checked .checkbox svg {
    opacity: 1;
  }

  .check-label {
    font-size: 12px;
    color: #e6edf2;
    font-weight: 500;
  }

  .fill-var-row {
    display: flex;
    gap: 5px;
    margin-top: 7px;
  }

  .fill-var-row .pill-btn {
    height: 24px;
    font-size: 11px;
  }

  .sc-note {
    margin-top: 6px;
    font-size: 10.6px;
    color: #96a3ac;
    line-height: 1.3;
    padding: 0 5px;
  }

  .actions {
    display: flex;
    justify-content: center;
    gap: 12px;
    width: 72%;
    margin: 0 auto;
  }

  .btn {
    flex: 1;
    height: 31px;
    border-radius: 5px;
    border: 1px solid #8a969e;
    background: #2c353c;
    color: #eef3f7;
    font-size: 12.4px;
    font-weight: 600;
    cursor: pointer;
    transition: background 0.12s ease, border-color 0.12s ease, opacity 0.12s ease;
  }

  .btn:hover:not(:disabled) {
    background: #37434d;
  }

  .btn-primary {
    border-color: #59b4d9;
    background: #2f4450;
  }

  .btn-primary:hover:not(:disabled) {
    background: #395564;
    border-color: #74c5e6;
  }

  .btn:disabled {
    opacity: 0.42;
    cursor: default;
  }

  .footer {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 7px;
    padding-top: 2px;
    color: #96a3ac;
    font-size: 13.2px;
    letter-spacing: 0.2px;
    pointer-events: none;
    cursor: default;
  }

  .footer svg {
    width: 16px;
    height: 16px;
    flex-shrink: 0;
  }
</style>
</head>
<body>
  <div class="app">
    <div class="topbar">
      <div class="topbar-title">dnbmaker</div>
    </div>

    <div class="content">
      <div class="top-controls">
        <fieldset class="group">
          <legend>Style</legend>
          <div class="pill-row" id="styleRow">
            <button type="button" class="pill-btn" data-style="ROLLING">ROLLING</button>
            <button type="button" class="pill-btn" data-style="STANDARD">STANDARD</button>
            <button type="button" class="pill-btn" data-style="STRAIGHT">STRAIGHT</button>
          </div>
        </fieldset>

        <fieldset class="group">
          <legend>Length</legend>
          <div class="pill-row" id="lengthRow">
            <button type="button" class="pill-btn" data-bars="8">8 bars</button>
            <button type="button" class="pill-btn" data-bars="16">16 bars</button>
          </div>
        </fieldset>
      </div>

      <fieldset class="group tracks-fieldset">
        <legend>Track Role Assignment</legend>
        <div class="tracks-list" id="tracksList">
          ${trackRowsHtml}
        </div>
      </fieldset>

      <div class="bottom-controls">
        <fieldset class="group">
          <legend>Fill</legend>
          <div class="check-list">
            <div class="check-row" id="fill8Check" role="checkbox" aria-checked="false" tabindex="0">
              <div class="checkbox">
                <svg viewBox="0 0 14 14"><polyline points="2.5 7.5 5.8 10.5 11.5 3.5"></polyline></svg>
              </div>
              <span class="check-label">End of 8th bar</span>
            </div>
            <div class="check-row" id="fill16Check" role="checkbox" aria-checked="true" tabindex="0">
              <div class="checkbox">
                <svg viewBox="0 0 14 14"><polyline points="2.5 7.5 5.8 10.5 11.5 3.5"></polyline></svg>
              </div>
              <span class="check-label">End of 16th bar</span>
            </div>
          </div>
          <div class="fill-var-row" id="fillVarRow">
            <button type="button" class="pill-btn" data-fill="1">Fill 1</button>
            <button type="button" class="pill-btn" data-fill="2">Fill 2</button>
            <button type="button" class="pill-btn" data-fill="3">Fill 3</button>
          </div>
        </fieldset>

        <fieldset class="group">
          <legend>SC from Kick Snare</legend>
          <div class="check-list">
            <div class="check-row" id="scKickCheck" role="checkbox" aria-checked="true" tabindex="0">
              <div class="checkbox">
                <svg viewBox="0 0 14 14"><polyline points="2.5 7.5 5.8 10.5 11.5 3.5"></polyline></svg>
              </div>
              <span class="check-label">Kick (-5 dB)</span>
            </div>
            <div class="check-row" id="scSnareCheck" role="checkbox" aria-checked="true" tabindex="0">
              <div class="checkbox">
                <svg viewBox="0 0 14 14"><polyline points="2.5 7.5 5.8 10.5 11.5 3.5"></polyline></svg>
              </div>
              <span class="check-label">Snare (-3 dB)</span>
            </div>
          </div>
          <div class="sc-note">Applies baked gain ducking to Hat clips.</div>
        </fieldset>
      </div>

      <div class="actions">
        <button type="button" class="btn btn-primary" id="generateBtn"${hasSources ? "" : " disabled"}>Generate</button>
        <button type="button" class="btn" id="cancelBtn">Cancel</button>
      </div>

      <div class="footer">
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <defs>
            <radialGradient id="igGrad" cx="30%" cy="107%" r="150%">
              <stop offset="0%" stop-color="#fdf497" />
              <stop offset="5%" stop-color="#fdf497" />
              <stop offset="45%" stop-color="#fd5949" />
              <stop offset="60%" stop-color="#d6249f" />
              <stop offset="90%" stop-color="#285AEB" />
            </radialGradient>
          </defs>
          <rect x="1" y="1" width="22" height="22" rx="5.5" ry="5.5" fill="url(#igGrad)" />
          <rect x="5" y="5" width="14" height="14" rx="3.8" ry="3.8" fill="none" stroke="#ffffff" stroke-width="1.8" />
          <circle cx="12" cy="12" r="3.3" fill="none" stroke="#ffffff" stroke-width="1.8" />
          <circle cx="16.3" cy="7.7" r="1.05" fill="#ffffff" />
        </svg>
        <span>instagram.com/lestrmusic</span>
      </div>
    </div>
  </div>

  <script>
    (function () {
      var hasSources = ${hasSources ? "true" : "false"};
      var state = {
        style: ${JSON.stringify(initialStyle)},
        bars: ${initialBars},
        fillBar8: ${initialFill8 ? "true" : "false"},
        fillBar16: ${initialFill16 ? "true" : "false"},
        fillVariation: ${initialFillVar},
        scKick: ${initialScKick ? "true" : "false"},
        scSnare: ${initialScSnare ? "true" : "false"}
      };

      var styleBtns = Array.prototype.slice.call(document.querySelectorAll("#styleRow .pill-btn"));
      var lengthBtns = Array.prototype.slice.call(document.querySelectorAll("#lengthRow .pill-btn"));
      var fillVarBtns = Array.prototype.slice.call(document.querySelectorAll("#fillVarRow .pill-btn"));
      var roleSelects = Array.prototype.slice.call(document.querySelectorAll(".role-select"));

      var fill8El = document.getElementById("fill8Check");
      var fill16El = document.getElementById("fill16Check");
      var scKickEl = document.getElementById("scKickCheck");
      var scSnareEl = document.getElementById("scSnareCheck");
      var generateBtn = document.getElementById("generateBtn");

      function setCheckUi(el, checked, disabled) {
        el.classList.toggle("checked", Boolean(checked));
        el.classList.toggle("disabled", Boolean(disabled));
        el.setAttribute("aria-checked", checked ? "true" : "false");
      }

      function syncUi() {
        styleBtns.forEach(function (btn) {
          btn.classList.toggle("active", btn.getAttribute("data-style") === state.style);
        });
        lengthBtns.forEach(function (btn) {
          btn.classList.toggle("active", Number(btn.getAttribute("data-bars")) === state.bars);
        });
        fillVarBtns.forEach(function (btn) {
          btn.classList.toggle("active", Number(btn.getAttribute("data-fill")) === state.fillVariation);
        });

        var disable16 = state.bars === 8;
        setCheckUi(fill8El, state.fillBar8, false);
        setCheckUi(fill16El, !disable16 && state.fillBar16, disable16);
        setCheckUi(scKickEl, state.scKick, false);
        setCheckUi(scSnareEl, state.scSnare, false);

        var anyAssigned = roleSelects.some(function (sel) {
          return sel.value !== "Ignore";
        });
        generateBtn.disabled = !(hasSources && anyAssigned);
      }

      function sendResult(resultString) {
        var msg = { method: "close_and_send", params: [String(resultString)] };
        if (window.chrome && window.chrome.webview && typeof window.chrome.webview.postMessage === "function") {
          window.chrome.webview.postMessage(msg);
        } else if (
          window.webkit &&
          window.webkit.messageHandlers &&
          window.webkit.messageHandlers.live &&
          typeof window.webkit.messageHandlers.live.postMessage === "function"
        ) {
          window.webkit.messageHandlers.live.postMessage(msg);
        }
      }

      function submitGenerate() {
        if (generateBtn.disabled) return;
        var assignments = roleSelects.map(function (sel) {
          return sel.value;
        });
        sendResult(
          JSON.stringify({
            style: state.style,
            bars: state.bars,
            fillBar8: state.fillBar8,
            fillBar16: state.bars === 16 && state.fillBar16,
            fillVariation: state.fillVariation,
            scKick: state.scKick,
            scSnare: state.scSnare,
            assignments: assignments
          })
        );
      }

      styleBtns.forEach(function (btn) {
        btn.addEventListener("click", function () {
          state.style = btn.getAttribute("data-style");
          if (state.style === "ROLLING") state.fillVariation = 1;
          else if (state.style === "STANDARD") state.fillVariation = 2;
          else if (state.style === "STRAIGHT") state.fillVariation = 3;
          syncUi();
        });
      });

      lengthBtns.forEach(function (btn) {
        btn.addEventListener("click", function () {
          var nextBars = Number(btn.getAttribute("data-bars"));
          if (nextBars !== state.bars) {
            state.bars = nextBars;
            if (nextBars === 8) {
              state.fillBar8 = true;
            } else {
              state.fillBar8 = false;
              state.fillBar16 = true;
            }
          }
          syncUi();
        });
      });

      fillVarBtns.forEach(function (btn) {
        btn.addEventListener("click", function () {
          state.fillVariation = Number(btn.getAttribute("data-fill"));
          syncUi();
        });
      });

      function bindToggle(el, getter, setter, isDisabledFn) {
        function toggle() {
          if (isDisabledFn && isDisabledFn()) return;
          setter(!getter());
          syncUi();
        }
        el.addEventListener("click", toggle);
        el.addEventListener("keydown", function (e) {
          if (e.key === " " || e.key === "Spacebar") {
            e.preventDefault();
            toggle();
          }
        });
      }

      bindToggle(
        fill8El,
        function () { return state.fillBar8; },
        function (v) { state.fillBar8 = v; },
      );
      bindToggle(
        fill16El,
        function () { return state.fillBar16; },
        function (v) { state.fillBar16 = v; },
        function () { return state.bars === 8; },
      );
      bindToggle(
        scKickEl,
        function () { return state.scKick; },
        function (v) { state.scKick = v; },
      );
      bindToggle(
        scSnareEl,
        function () { return state.scSnare; },
        function (v) { state.scSnare = v; },
      );

      roleSelects.forEach(function (sel) {
        sel.addEventListener("change", syncUi);
      });

      generateBtn.addEventListener("click", submitGenerate);
      document.getElementById("cancelBtn").addEventListener("click", function () {
        sendResult("cancel");
      });

      document.addEventListener("keydown", function (e) {
        if (e.key === "Escape") {
          e.preventDefault();
          sendResult("cancel");
        } else if (e.key === "Enter") {
          e.preventDefault();
          submitGenerate();
        }
      });

      syncUi();
    })();
  </script>
</body>
</html>`;

  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

function buildErrorDialogUrl(message: string): string {
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>dnbmaker — Error</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; user-select: none; -webkit-user-select: none; }
  html, body {
    width: 100%; height: 100%; overflow: hidden;
    background: #2c353c; color: #e6edf2;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    font-size: 13px;
  }
  .app { display: flex; flex-direction: column; height: 100%; }
  .topbar {
    height: 34px; background: #232b31; border-bottom: 1px solid #3b464f;
    display: flex; align-items: center; justify-content: center; flex-shrink: 0;
  }
  .topbar-title { font-size: 14px; font-weight: 600; color: #e37b74; }
  .content {
    flex: 1; padding: 14px 16px; display: flex; flex-direction: column;
    justify-content: space-between; gap: 12px;
  }
  .error-box {
    border: 1.5px solid #cf6760; border-radius: 7px; background: #362829;
    padding: 10px 13px; font-size: 12.4px; line-height: 1.44;
    color: #f4e8e7; text-align: center; overflow-wrap: anywhere;
  }
  .actions { display: flex; justify-content: center; }
  .btn {
    width: 110px; height: 30px; border-radius: 5px;
    border: 1px solid #59b4d9; background: #2f4450; color: #eef3f7;
    font-size: 12.2px; font-weight: 600; cursor: pointer;
  }
  .btn:hover { background: #395564; border-color: #74c5e6; }
</style>
</head>
<body>
  <div class="app">
    <div class="topbar"><div class="topbar-title">dnbmaker — Error</div></div>
    <div class="content">
      <div class="error-box">${escapeHtml(message)}</div>
      <div class="actions"><button type="button" class="btn" id="okBtn">OK</button></div>
    </div>
  </div>
  <script>
    (function () {
      function closeDialog() {
        var msg = { method: "close_and_send", params: ["ok"] };
        if (window.chrome && window.chrome.webview && typeof window.chrome.webview.postMessage === "function") {
          window.chrome.webview.postMessage(msg);
        } else if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.live) {
          window.webkit.messageHandlers.live.postMessage(msg);
        }
      }
      document.getElementById("okBtn").addEventListener("click", closeDialog);
      document.addEventListener("keydown", function (e) {
        if (e.key === "Escape" || e.key === "Enter") { e.preventDefault(); closeDialog(); }
      });
    })();
  </script>
</body>
</html>`;

  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

async function showErrorDialog(
  context: ExtensionContext<"1.0.0">,
  message: string,
): Promise<void> {
  try {
    await context.ui.showModalDialog(
      buildErrorDialogUrl(message),
      ERROR_DIALOG_WIDTH,
      ERROR_DIALOG_HEIGHT,
    );
  } catch {
    // Ignore if dialog was dismissed
  }
}

function parseDialogConfig(raw: string, expectedTrackCount: number): DialogConfig | null {
  if (!raw || raw === "cancel") return null;

  try {
    const parsed = JSON.parse(raw) as Partial<DialogConfig>;
    if (!parsed || typeof parsed !== "object") return null;

    const style: StyleName =
      parsed.style === "STANDARD" || parsed.style === "STRAIGHT" ? parsed.style : "ROLLING";
    const bars: 8 | 16 = parsed.bars === 8 ? 8 : 16;
    const fillVariation: FillVariation =
      parsed.fillVariation === 2 || parsed.fillVariation === 3 ? parsed.fillVariation : 1;

    const validRoleSet = new Set<string>([...ALL_ROLES, "Ignore"]);
    const rawAssignments = Array.isArray(parsed.assignments) ? parsed.assignments : [];
    const assignments: TrackRoleAssignment[] = [];
    for (let i = 0; i < expectedTrackCount; i++) {
      const val = rawAssignments[i];
      assignments.push(
        typeof val === "string" && validRoleSet.has(val)
          ? (val as TrackRoleAssignment)
          : "Ignore",
      );
    }

    return {
      style,
      bars,
      fillBar8: Boolean(parsed.fillBar8),
      fillBar16: bars === 16 && Boolean(parsed.fillBar16),
      fillVariation,
      scKick: Boolean(parsed.scKick),
      scSnare: Boolean(parsed.scSnare),
      assignments,
    };
  } catch {
    return null;
  }
}

function readSampleNormalized(
  buf: Buffer,
  pos: number,
  audioFormat: number,
  bitsPerSample: number,
): number {
  if (audioFormat === 1 && bitsPerSample === 16) {
    return buf.readInt16LE(pos) / 32768;
  }
  if (audioFormat === 1 && bitsPerSample === 24) {
    let sample = buf[pos]! | (buf[pos + 1]! << 8) | (buf[pos + 2]! << 16);
    if (sample & 0x800000) sample |= ~0xffffff;
    return sample / 8388608;
  }
  if (audioFormat === 1 && bitsPerSample === 32) {
    return buf.readInt32LE(pos) / 2147483648;
  }
  return buf.readFloatLE(pos);
}

function scaleSampleInPlace(
  buf: Buffer,
  pos: number,
  gain: number,
  audioFormat: number,
  bitsPerSample: number,
): void {
  if (audioFormat === 1 && bitsPerSample === 16) {
    const sample = buf.readInt16LE(pos);
    buf.writeInt16LE(clamp(Math.round(sample * gain), -32768, 32767), pos);
  } else if (audioFormat === 1 && bitsPerSample === 24) {
    let sample = buf[pos]! | (buf[pos + 1]! << 8) | (buf[pos + 2]! << 16);
    if (sample & 0x800000) sample |= ~0xffffff;
    const scaled = clamp(Math.round(sample * gain), -8388608, 8388607);
    buf[pos] = scaled & 0xff;
    buf[pos + 1] = (scaled >> 8) & 0xff;
    buf[pos + 2] = (scaled >> 16) & 0xff;
  } else if (audioFormat === 1 && bitsPerSample === 32) {
    const sample = buf.readInt32LE(pos);
    buf.writeInt32LE(clamp(Math.round(sample * gain), -2147483648, 2147483647), pos);
  } else if (audioFormat === 3 && bitsPerSample === 32) {
    const sample = buf.readFloatLE(pos);
    buf.writeFloatLE(sample * gain, pos);
  }
}

function buildWav(
  audioFormat: number,
  numChannels: number,
  sampleRate: number,
  bitsPerSample: number,
  pcmData: Buffer,
  frameCount: number,
): Buffer {
  const bytesPerSample = bitsPerSample / 8;
  const blockAlign = numChannels * bytesPerSample;
  const byteRate = sampleRate * blockAlign;

  if (audioFormat === 3) {
    const header = Buffer.alloc(58);
    header.write("RIFF", 0, 4, "ascii");
    header.writeUInt32LE(50 + pcmData.length, 4);
    header.write("WAVE", 8, 4, "ascii");
    header.write("fmt ", 12, 4, "ascii");
    header.writeUInt32LE(18, 16);
    header.writeUInt16LE(3, 20);
    header.writeUInt16LE(numChannels, 22);
    header.writeUInt32LE(sampleRate, 24);
    header.writeUInt32LE(byteRate, 28);
    header.writeUInt16LE(blockAlign, 32);
    header.writeUInt16LE(32, 34);
    header.writeUInt16LE(0, 36);
    header.write("fact", 38, 4, "ascii");
    header.writeUInt32LE(4, 42);
    header.writeUInt32LE(frameCount, 46);
    header.write("data", 50, 4, "ascii");
    header.writeUInt32LE(pcmData.length, 54);
    return Buffer.concat([header, pcmData]);
  }

  const header = Buffer.alloc(44);
  header.write("RIFF", 0, 4, "ascii");
  header.writeUInt32LE(36 + pcmData.length, 4);
  header.write("WAVE", 8, 4, "ascii");
  header.write("fmt ", 12, 4, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(audioFormat, 20);
  header.writeUInt16LE(numChannels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write("data", 36, 4, "ascii");
  header.writeUInt32LE(pcmData.length, 40);

  return Buffer.concat([header, pcmData]);
}

function processWavBuffer(
  buffer: Buffer,
  options: {
    targetDurationSec?: number;
    gainDb: number;
    applyFadeOut3ms: boolean;
  },
): Buffer {
  if (
    buffer.length < 44 ||
    buffer.toString("ascii", 0, 4) !== "RIFF" ||
    buffer.toString("ascii", 8, 12) !== "WAVE"
  ) {
    throw new Error("Unsupported file format (WAV expected).");
  }

  let audioFormat = 0;
  let numChannels = 0;
  let sampleRate = 0;
  let blockAlign = 0;
  let bitsPerSample = 0;
  let dataOffset = -1;
  let dataSize = 0;

  let offset = 12;
  while (offset + 8 <= buffer.length) {
    const chunkId = buffer.toString("ascii", offset, offset + 4);
    const chunkSize = buffer.readUInt32LE(offset + 4);
    const chunkDataStart = offset + 8;

    if (chunkId === "fmt " && chunkDataStart + 16 <= buffer.length) {
      audioFormat = buffer.readUInt16LE(chunkDataStart);
      numChannels = buffer.readUInt16LE(chunkDataStart + 2);
      sampleRate = buffer.readUInt32LE(chunkDataStart + 4);
      blockAlign = buffer.readUInt16LE(chunkDataStart + 12);
      bitsPerSample = buffer.readUInt16LE(chunkDataStart + 14);

      if (audioFormat === 0xfffe && chunkSize >= 40 && chunkDataStart + 26 <= buffer.length) {
        audioFormat = buffer.readUInt16LE(chunkDataStart + 24);
      }
    } else if (chunkId === "data" && dataOffset === -1) {
      dataOffset = chunkDataStart;
      dataSize = Math.min(chunkSize, buffer.length - chunkDataStart);
    }

    offset = chunkDataStart + chunkSize + (chunkSize % 2);
  }

  if (dataOffset === -1 || sampleRate <= 0 || numChannels <= 0 || blockAlign <= 0) {
    throw new Error("Failed to parse WAV headers.");
  }

  const isPcm =
    audioFormat === 1 && (bitsPerSample === 16 || bitsPerSample === 24 || bitsPerSample === 32);
  const isFloat = audioFormat === 3 && bitsPerSample === 32;

  if (!isPcm && !isFloat) {
    throw new Error(`Unsupported WAV format (format=${audioFormat}, bits=${bitsPerSample}).`);
  }

  const bytesPerSample = bitsPerSample / 8;
  const totalFrames = Math.floor(dataSize / blockAlign);

  let effectiveFrames = totalFrames;
  if (options.targetDurationSec !== undefined && options.targetDurationSec > 0) {
    const requestedFrames = Math.round(options.targetDurationSec * sampleRate);
    if (requestedFrames > 0 && requestedFrames < totalFrames) {
      effectiveFrames = requestedFrames;
    }
  }

  let collapseToMono = false;
  if (numChannels === 2 && effectiveFrames > 0) {
    collapseToMono = true;
    for (let f = 0; f < effectiveFrames; f++) {
      const framePos = dataOffset + f * blockAlign;
      const left = readSampleNormalized(buffer, framePos, audioFormat, bitsPerSample);
      const right = readSampleNormalized(
        buffer,
        framePos + bytesPerSample,
        audioFormat,
        bitsPerSample,
      );
      if (Math.abs(left - right) > DUAL_MONO_TOLERANCE) {
        collapseToMono = false;
        break;
      }
    }
  }

  const outChannels = collapseToMono ? 1 : numChannels;
  const outBlockAlign = outChannels * bytesPerSample;
  const pcmOut = Buffer.alloc(effectiveFrames * outBlockAlign);

  if (collapseToMono) {
    for (let f = 0; f < effectiveFrames; f++) {
      const srcPos = dataOffset + f * blockAlign;
      const dstPos = f * outBlockAlign;
      buffer.copy(pcmOut, dstPos, srcPos, srcPos + bytesPerSample);
    }
  } else {
    buffer.copy(pcmOut, 0, dataOffset, dataOffset + effectiveFrames * blockAlign);
  }

  const linearGain = options.gainDb === 0 ? 1.0 : Math.pow(10, options.gainDb / 20);
  if (Math.abs(linearGain - 1.0) > 1e-6) {
    for (let f = 0; f < effectiveFrames; f++) {
      const frameOffset = f * outBlockAlign;
      for (let ch = 0; ch < outChannels; ch++) {
        scaleSampleInPlace(
          pcmOut,
          frameOffset + ch * bytesPerSample,
          linearGain,
          audioFormat,
          bitsPerSample,
        );
      }
    }
  }

  if (options.applyFadeOut3ms && effectiveFrames > 0) {
    const requestedFadeFrames = Math.round((sampleRate * FADE_OUT_MS) / 1000);
    const fadeFrames = Math.min(requestedFadeFrames, effectiveFrames);
    for (let i = 0; i < fadeFrames; i++) {
      const t = i / fadeFrames;
      const fadeGain = t * t;
      const outFrameOffset = (effectiveFrames - 1 - i) * outBlockAlign;
      for (let ch = 0; ch < outChannels; ch++) {
        scaleSampleInPlace(
          pcmOut,
          outFrameOffset + ch * bytesPerSample,
          fadeGain,
          audioFormat,
          bitsPerSample,
        );
      }
    }
  }

  return buildWav(audioFormat, outChannels, sampleRate, bitsPerSample, pcmOut, effectiveFrames);
}

async function generatePattern(
  context: ExtensionContext<"1.0.0">,
  sources: SourceTrackInfo[],
  config: DialogConfig,
): Promise<void> {
  const fillBars = new Set<number>();
  if (config.fillBar8) fillBars.add(7);
  if (config.bars === 16 && config.fillBar16) fillBars.add(15);

  const totalBeats = config.bars * 4;
  const tempo = context.application.song.tempo;
  const batchColor = PALETTE_COLORS[Math.floor(Math.random() * PALETTE_COLORS.length)]!;

  const refKickTimes = buildRolePattern(
    config.style,
    config.bars,
    fillBars,
    config.fillVariation,
    "Kick",
    [],
    [],
    false,
    false,
  ).map((e) => e.startTime);

  const refSnareTimes = buildRolePattern(
    config.style,
    config.bars,
    fillBars,
    config.fillVariation,
    "Snare",
    [],
    [],
    false,
    false,
  ).map((e) => e.startTime);

  interface TrackGenerationPlan {
    source: SourceTrackInfo;
    role: DrumRole;
    outputTrackName: string;
    events: PatternEvent[];
    origVolume: number;
    origPanning: number;
    origSends: number[];
    origDuration: number;
    origFilePath: string;
    origWarping: boolean;
    origWarpMode: WarpMode;
    placements: ResolvedClipPlacement[];
  }

  const plans: TrackGenerationPlan[] = [];
  for (let i = 0; i < sources.length; i++) {
    const role = config.assignments[i];
    if (!role || role === "Ignore") continue;

    const source = sources[i]!;
    const events = buildRolePattern(
      config.style,
      config.bars,
      fillBars,
      config.fillVariation,
      role,
      refKickTimes,
      refSnareTimes,
      config.scKick,
      config.scSnare,
    );

    if (events.length === 0) continue;

    const [origVolume, origPanning, origSends] = await Promise.all([
      source.track.mixer.volume.getValue(),
      source.track.mixer.panning.getValue(),
      Promise.all(source.track.mixer.sends.map((s) => s.getValue())),
    ]);

    plans.push({
      source,
      role,
      outputTrackName: `${role}-${config.style}`,
      events,
      origVolume,
      origPanning,
      origSends,
      origDuration: source.clip.duration,
      origFilePath: source.clip.filePath,
      origWarping: source.clip.warping,
      origWarpMode: source.clip.warpMode,
      placements: [],
    });
  }

  if (plans.length === 0) {
    await showErrorDialog(
      context,
      `No active events to generate for ${config.style} with the selected track roles.`,
    );
    return;
  }

  let fatalError: string | null = null;

  await context.ui.withinProgressDialog(
    `dnbmaker: ${config.style} (${config.bars} bars)`,
    { progress: 0 },
    async (update, abortSignal) => {
      const tempFilesToClean: string[] = [];
      const importedFilesToClean: string[] = [];
      const stagedVariants = new Map<string, string>();
      const importedVariants = new Map<string, string>();
      let committed = false;

      try {
        // Stage 1: Prepare audio variants
        for (let pIdx = 0; pIdx < plans.length; pIdx++) {
          if (abortSignal.aborted) return;

          const plan = plans[pIdx]!;
          const progress = Math.round((pIdx / plans.length) * 45);
          await update(`Preparing audio: ${plan.outputTrackName}`, progress);

          let rawSourceWav: Buffer | null = null;
          const loadSourceWav = async (): Promise<Buffer> => {
            if (rawSourceWav) return rawSourceWav;

            const renderedPath = await context.resources.renderPreFxAudio(
              plan.source.track,
              plan.source.clip.startTime,
              plan.source.clip.endTime,
            );
            tempFilesToClean.push(renderedPath);

            if (!renderedPath.toLowerCase().endsWith(".wav")) {
              throw new Error(
                "Record File Type must be set to WAV in Live Settings (Settings → Record, Warp & Launch → File Type).",
              );
            }

            rawSourceWav = await fs.readFile(renderedPath);
            return rawSourceWav;
          };

          for (let eIdx = 0; eIdx < plan.events.length; eIdx++) {
            if (abortSignal.aborted) return;

            const ev = plan.events[eIdx]!;
            const nextStart =
              eIdx + 1 < plan.events.length ? plan.events[eIdx + 1]!.startTime : totalBeats;
            const limitEnd = ev.forceCutAt !== undefined ? Math.min(nextStart, ev.forceCutAt) : nextStart;
            const maxAllowedBeats = Math.max(0.0625, limitEnd - ev.startTime);

            const isTrimmed = plan.origDuration > maxAllowedBeats + EPS;
            const finalDuration = isTrimmed ? maxAllowedBeats : plan.origDuration;
            const needsProcessing = isTrimmed || Math.abs(ev.gainDb) > EPS;

            if (!needsProcessing) {
              plan.placements.push({
                startTime: ev.startTime,
                duration: finalDuration,
                filePath: plan.origFilePath,
                isWarped: plan.origWarping,
                warpMode: plan.origWarpMode,
                name: plan.source.clipName || plan.role,
              });
              continue;
            }

            const trimKey = isTrimmed ? finalDuration.toFixed(4) : "full";
            const gainKey = ev.gainDb.toFixed(1);
            const cacheKey = `${pIdx}|${trimKey}|${gainKey}|${isTrimmed ? "f3" : "nf"}`;

            if (!stagedVariants.has(cacheKey)) {
              const wavBuf = await loadSourceWav();
              if (abortSignal.aborted) return;

              const targetDurationSec =
                isTrimmed && tempo > 0 ? (finalDuration * 60) / tempo : undefined;
              const processedWav = processWavBuffer(wavBuf, {
                targetDurationSec,
                gainDb: ev.gainDb,
                applyFadeOut3ms: isTrimmed,
              });

              const tempDir = context.environment.tempDirectory ?? path.dirname(plan.origFilePath);
              const outName = `${sanitizeFileName(plan.source.clipName || plan.role)}_dnb_${trimKey}_${gainKey}db_${Date.now()}_${stagedVariants.size}.wav`;
              const outPath = path.join(tempDir, outName);

              await fs.writeFile(outPath, processedWav);
              tempFilesToClean.push(outPath);
              stagedVariants.set(cacheKey, outPath);
            }

            plan.placements.push({
              startTime: ev.startTime,
              duration: finalDuration,
              filePath: cacheKey,
              isWarped: plan.origWarping,
              warpMode: plan.origWarpMode,
              name: plan.source.clipName || plan.role,
            });
          }
        }

        if (abortSignal.aborted) return;

        // Stage 2: Import processed WAV variants into project
        const variantEntries = Array.from(stagedVariants.entries());
        for (let i = 0; i < variantEntries.length; i++) {
          if (abortSignal.aborted) return;

          const [cacheKey, outPath] = variantEntries[i]!;
          const progress = 45 + Math.round((i / Math.max(1, variantEntries.length)) * 20);
          await update(`Importing processed audio (${i + 1}/${variantEntries.length})...`, progress);

          const importedPath = await context.resources.importIntoProject(outPath);
          importedFilesToClean.push(importedPath);
          importedVariants.set(cacheKey, importedPath);
        }

        if (abortSignal.aborted) return;

        for (const plan of plans) {
          for (const pl of plan.placements) {
            const imported = importedVariants.get(pl.filePath);
            if (imported) {
              pl.filePath = imported;
            }
          }
        }

        // Stage 3: Create tracks sequentially below the bottom-most selected track
        // Note: In Live, each createAudioTrack() inserts right after the newly selected created track,
        // so sequential creation preserves top-to-bottom order directly below the last selected track.
        await update("Creating tracks...", 70);
        const song = context.application.song;
        const newTracks: AudioTrack<"1.0.0">[] = [];
        for (let i = 0; i < plans.length; i++) {
          if (abortSignal.aborted) return;
          const createdTrack = await song.createAudioTrack();
          newTracks.push(createdTrack);
        }

        context.withinTransaction(() => {
          for (let i = 0; i < plans.length; i++) {
            newTracks[i]!.name = plans[i]!.outputTrackName;
          }
        });

        await context.withinTransaction(() =>
          Promise.all(
            plans.flatMap((plan, i) => {
              const targetTrack = newTracks[i]!;
              const ops: Promise<void>[] = [
                targetTrack.mixer.volume.setValue(plan.origVolume),
                targetTrack.mixer.panning.setValue(plan.origPanning),
              ];
              const sendCount = Math.min(plan.origSends.length, targetTrack.mixer.sends.length);
              for (let s = 0; s < sendCount; s++) {
                ops.push(targetTrack.mixer.sends[s]!.setValue(plan.origSends[s]!));
              }
              return ops;
            }),
          ),
        );

        // Stage 4: Place clips on each generated track starting at 1.1.1 (0.0 beats)
        for (let i = 0; i < plans.length; i++) {
          if (abortSignal.aborted) return;

          const plan = plans[i]!;
          const targetTrack = newTracks[i]!;
          const progress = 72 + Math.round((i / plans.length) * 26);
          await update(
            `Building ${plan.outputTrackName} (${plan.placements.length} clips)...`,
            progress,
          );

          const createdClips = await context.withinTransaction(() =>
            Promise.all(
              plan.placements.map((pl) =>
                targetTrack
                  .createAudioClip({
                    filePath: pl.filePath,
                    startTime: pl.startTime,
                    duration: pl.duration,
                    isWarped: pl.isWarped,
                  })
                  .then((clip) => ({ clip, pl })),
              ),
            ),
          );

          context.withinTransaction(() => {
            for (const { clip, pl } of createdClips) {
              clip.name = pl.name;
              clip.color = batchColor;
              if (pl.isWarped) {
                clip.warpMode = pl.warpMode;
              }
            }
          });
        }

        committed = true;
        await update("Done", 100);
      } catch (e) {
        fatalError = e instanceof Error ? e.message : String(e);
        console.error("dnbmaker error:", e);
      } finally {
        await Promise.all(
          tempFilesToClean.map((filePath) => fs.unlink(filePath).catch(() => undefined)),
        );
        if (!committed && importedFilesToClean.length > 0) {
          await Promise.all(
            importedFilesToClean.flatMap((filePath) => [
              fs.unlink(filePath).catch(() => undefined),
              fs.unlink(`${filePath}.asd`).catch(() => undefined),
            ]),
          );
        }
      }
    },
  );

  if (fatalError) {
    await showErrorDialog(context, fatalError);
  }
}

export function activate(activation: ActivationContext): void {
  const context = initialize(activation, "1.0.0");

  context.commands.registerCommand("dnbmaker.openDialog", (arg: unknown) => {
    void (async () => {
      const selection = arg as ArrangementSelection;
      const selectedTrackSet = new Set<AudioTrack<"1.0.0">>();
      for (const handle of selection.selected_lanes) {
        const obj = context.getObjectFromHandle(handle, DataModelObject);
        if (obj instanceof AudioTrack) {
          selectedTrackSet.add(obj);
        }
      }

      // Preserve exact top-to-bottom arrangement order from song.tracks
      const orderedSelectedTracks = context.application.song.tracks.filter(
        (t): t is AudioTrack<"1.0.0"> =>
          t instanceof AudioTrack && selectedTrackSet.has(t),
      );

      const savedState = await loadRememberedState(context);
      const usedRoles = new Set<DrumRole>();
      const sources: SourceTrackInfo[] = [];

      for (const track of orderedSelectedTracks) {
        const activeAudioClips = track.arrangementClips
          .filter(
            (c): c is AudioClip<"1.0.0"> =>
              c instanceof AudioClip && !c.muted && c.duration > EPS,
          )
          .sort((a, b) => a.startTime - b.startTime);

        const leftmost = activeAudioClips[0];
        if (!leftmost) continue;

        const filePath = leftmost.filePath ?? "";
        const fileBaseName = filePath ? path.basename(filePath, path.extname(filePath)) : "";
        const rememberedRole = lookupRememberedRole(
          savedState,
          track.name,
          leftmost.name,
          filePath,
        );

        let suggestedRole: TrackRoleAssignment;
        if (rememberedRole) {
          suggestedRole = rememberedRole;
          if (rememberedRole !== "Ignore") {
            usedRoles.add(rememberedRole);
          }
        } else {
          suggestedRole = detectRoleFromText(
            track.name,
            leftmost.name,
            fileBaseName,
            usedRoles,
          );
        }

        sources.push({
          index: sources.length,
          track,
          clip: leftmost,
          trackName: track.name,
          clipName: leftmost.name,
          fileBaseName,
          filePath,
          suggestedRole,
        });
      }

      let result: string;
      try {
        result = await context.ui.showModalDialog(
          buildDialogUrl(sources, savedState),
          DIALOG_WIDTH,
          DIALOG_HEIGHT,
        );
      } catch {
        return;
      }

      if (sources.length === 0) return;

      const config = parseDialogConfig(result, sources.length);
      if (!config) return;

      await saveRememberedState(context, sources, config);
      await generatePattern(context, sources, config);
    })().catch((e) => {
      console.error("dnbmaker error:", e);
      const msg = e instanceof Error ? e.message : String(e);
      void showErrorDialog(context, msg);
    });
  });

  void context.ui
    .registerContextMenuAction(
      "AudioTrack.ArrangementSelection",
      "dnbmaker: let's go!",
      "dnbmaker.openDialog",
    )
    .catch((e) => console.error("dnbmaker menu registration error:", e));
}
