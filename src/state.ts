import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { ExtensionContext } from "@ableton-extensions/sdk";
import {
  ALL_ROLES,
  ASSIGNMENT_MEMORY_TTL_MS,
  ROLE_DONT_USE,
  type DialogConfig,
  type DrumRole,
  type RememberedAssignmentEntry,
  type RememberedUiState,
  type SourceTrackInfo,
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
  return path.join(dir, "dnbmaker_state_v3.json");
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
    preservePitch: config.preservePitch,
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

  return ROLE_DONT_USE;
}
