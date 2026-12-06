import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { ExtensionContext } from "@ableton-extensions/sdk";
import {
  ALL_FILL_VARIATIONS,
  ALL_ROLES,
  ALL_STYLES,
  ASSIGNMENT_MEMORY_TTL_MS,
  ROLE_DONT_USE,
  type DialogConfig,
  type DrumRole,
  type FillVariation,
  type RememberedAssignmentEntry,
  type RememberedUiState,
  type SourceTrackInfo,
  type StyleName,
  type TrackRoleAssignment,
} from "./types";

let inMemoryState: RememberedUiState | null = null;

export function normalizeRoleValue(val: unknown): TrackRoleAssignment {
  if (val === "Ignore" || val === ROLE_DONT_USE) {
    return ROLE_DONT_USE;
  }
  if (typeof val === "string" && (ALL_ROLES as readonly string[]).includes(val)) {
    return val as DrumRole;
  }
  return ROLE_DONT_USE;
}

export function normalizeStyleValue(val: unknown): StyleName {
  if (typeof val === "string" && (ALL_STYLES as readonly string[]).includes(val)) {
    return val as StyleName;
  }
  return "ROLLING";
}

export function normalizeFillVariation(val: unknown): FillVariation {
  const num = Number(val);
  if ((ALL_FILL_VARIATIONS as readonly number[]).includes(num)) {
    return num as FillVariation;
  }
  return 1;
}

function sanitizeLoadedState(raw: unknown, now: number): RememberedUiState | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.updatedAt !== "number" || now - obj.updatedAt > ASSIGNMENT_MEMORY_TTL_MS) {
    return null;
  }

  const style = normalizeStyleValue(obj.style);
  const bars: 8 | 16 = obj.bars === 8 ? 8 : 16;
  const fillVariation = normalizeFillVariation(obj.fillVariation);

  const byKey: Record<string, RememberedAssignmentEntry> = {};
  if (obj.byKey && typeof obj.byKey === "object") {
    for (const [k, v] of Object.entries(obj.byKey as Record<string, unknown>)) {
      if (v && typeof v === "object") {
        const entry = v as Record<string, unknown>;
        if (
          typeof entry.updatedAt === "number" &&
          now - entry.updatedAt <= ASSIGNMENT_MEMORY_TTL_MS
        ) {
          byKey[k] = {
            role: normalizeRoleValue(entry.role),
            updatedAt: entry.updatedAt,
          };
        }
      }
    }
  }

  return {
    updatedAt: obj.updatedAt,
    style,
    bars,
    fillBar8: Boolean(obj.fillBar8),
    fillBar16: bars === 16 && Boolean(obj.fillBar16),
    fillVariation,
    scToHat: obj.scToHat === undefined ? true : Boolean(obj.scToHat),
    scToHatAdd: Boolean(obj.scToHatAdd),
    scFromKick: obj.scFromKick === undefined ? true : Boolean(obj.scFromKick),
    scFromSnare: obj.scFromSnare === undefined ? true : Boolean(obj.scFromSnare),
    byKey,
  };
}

function getSourceKeys(trackName: string, clipName: string, filePath: string): string[] {
  const keys: string[] = [];
  if (filePath) {
    keys.push(`file:${filePath.toLowerCase()}|track:${trackName.trim().toLowerCase()}`);
    keys.push(`file:${filePath.toLowerCase()}`);
  } else {
    keys.push(`track:${trackName.trim().toLowerCase()}|clip:${clipName.trim().toLowerCase()}`);
  }
  return keys;
}

function getStateFilePath(context: ExtensionContext<"1.0.0">): string | null {
  const dir = context.environment.storageDirectory ?? context.environment.tempDirectory;
  if (!dir) return null;
  return path.join(dir, "dnbmaker_state_v4.json");
}

export async function loadRememberedState(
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
    const validated = sanitizeLoadedState(JSON.parse(raw), now);
    if (!validated) return null;
    inMemoryState = validated;
    return validated;
  } catch {
    return null;
  }
}

export async function saveRememberedState(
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
        byKey[k] = {
          role: normalizeRoleValue(entry.role),
          updatedAt: entry.updatedAt,
        };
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
    scToHat: config.scToHat,
    scToHatAdd: config.scToHatAdd,
    scFromKick: config.scFromKick,
    scFromSnare: config.scFromSnare,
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

export function lookupRememberedRole(
  state: RememberedUiState | null,
  trackName: string,
  clipName: string,
  filePath: string,
): TrackRoleAssignment | null {
  if (!state || !state.byKey) return null;
  const now = Date.now();
  if (now - state.updatedAt > ASSIGNMENT_MEMORY_TTL_MS) return null;

  const keys = getSourceKeys(trackName, clipName, filePath);
  for (const key of keys) {
    const entry = state.byKey[key];
    if (entry && now - entry.updatedAt <= ASSIGNMENT_MEMORY_TTL_MS) {
      return normalizeRoleValue(entry.role);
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

export function detectRoleFromText(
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
  const hasPhrase = (...phrases: string[]): boolean =>
    phrases.some((p) => ` ${normalized} `.includes(` ${p} `));

  const tryPick = (primary: DrumRole, secondary?: DrumRole): TrackRoleAssignment => {
    if (!usedRoles.has(primary)) {
      usedRoles.add(primary);
      return primary;
    }
    if (secondary && !usedRoles.has(secondary)) {
      usedRoles.add(secondary);
      return secondary;
    }
    return ROLE_DONT_USE;
  };

  if (hasToken("ghost", "ghosts") || hasPhrase("snare ghost", "ghost snare")) {
    return tryPick("Snare Ghost");
  }

  if (
    hasPhrase("hat add", "hihat add", "hi hat add", "open hat", "open hihat", "open hi hat") ||
    (hasToken("hat", "hats", "hihat", "hihats", "hh") && hasToken("add", "open", "oh", "2")) ||
    hasToken("openhat", "oh")
  ) {
    return tryPick("Hat Add");
  }

  if (
    hasPhrase("tom add") ||
    (hasToken("tom", "toms") && hasToken("add", "2", "low", "high", "hi"))
  ) {
    return tryPick("Tom Add", "Tom");
  }

  if (
    hasToken("kick", "kicks", "kik", "bd", "kickdrum", "bassdrum") ||
    hasPhrase("bass drum")
  ) {
    return tryPick("Kick");
  }

  if (hasToken("snare", "snares", "snr", "sd", "clap", "claps")) {
    return tryPick("Snare", "Snare Ghost");
  }

  if (
    hasToken("hat", "hats", "hihat", "hihats", "hh", "ch", "closedhat") ||
    hasPhrase("hi hat", "closed hat")
  ) {
    return tryPick("Hat", "Hat Add");
  }

  if (hasToken("ride", "rides")) {
    return tryPick("Ride");
  }

  if (hasToken("crash", "crashes", "cymbal", "cymbals")) {
    return tryPick("Crash");
  }

  if (hasToken("tom", "toms")) {
    return tryPick("Tom", "Tom Add");
  }

  if (hasToken("perc", "percussion", "fill", "bongo", "conga", "rim", "rimshot")) {
    return tryPick("Tom Add", "Tom");
  }

  return ROLE_DONT_USE;
}
