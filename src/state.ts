import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { ExtensionContext } from "@ableton-extensions/sdk";
import {
  ALL_FILL_VARIATIONS,
  ALL_ROLES,
  ALL_STYLES,
  ASSIGNMENT_MEMORY_TTL_MS,
  BACKUP_CLIP_PREFIX,
  MAX_REMEMBERED_KEYS,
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

export interface ExtraMemoryBinding {
  trackName: string;
  clipName: string;
  filePaths: string[];
  role: TrackRoleAssignment;
}

function createSafeDict(): Record<string, RememberedAssignmentEntry> {
  return Object.create(null) as Record<string, RememberedAssignmentEntry>;
}

function hasOwn(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

export function stripBackupPrefix(name: string): string {
  let out = name.trim();
  while (out.startsWith(BACKUP_CLIP_PREFIX)) {
    out = out.slice(BACKUP_CLIP_PREFIX.length).trim();
  }
  return out;
}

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

function isGenericTrackName(trackName: string): boolean {
  const trimmed = trackName.trim();
  if (!trimmed) return true;
  return /^(\d+\s*[-.\s]*)?(audio|track|аудио)(\s*\d+)?$/i.test(trimmed);
}

function getSourceKeys(trackName: string, clipName: string, filePath: string): string[] {
  const keys: string[] = [];
  const cleanTrack = trackName.trim().toLowerCase();
  const cleanClip = stripBackupPrefix(clipName).trim().toLowerCase();
  const cleanFile = filePath.trim().toLowerCase();

  if (cleanFile) {
    if (cleanTrack) {
      keys.push(`file:${cleanFile}|track:${cleanTrack}`);
    }
    keys.push(`file:${cleanFile}`);
  }
  if (cleanTrack && cleanClip) {
    keys.push(`track:${cleanTrack}|clip:${cleanClip}`);
  }
  if (cleanTrack && !isGenericTrackName(trackName)) {
    keys.push(`track:${cleanTrack}`);
  }
  return keys;
}

function pruneRememberedKeys(
  rawDict: Record<string, RememberedAssignmentEntry>,
  now: number,
): Record<string, RememberedAssignmentEntry> {
  const freshEntries: Array<[string, RememberedAssignmentEntry]> = [];
  for (const key of Object.keys(rawDict)) {
    const entry = rawDict[key];
    if (entry && now - entry.updatedAt <= ASSIGNMENT_MEMORY_TTL_MS) {
      freshEntries.push([key, entry]);
    }
  }

  freshEntries.sort((a, b) => b[1].updatedAt - a[1].updatedAt);
  const limited = freshEntries.slice(0, MAX_REMEMBERED_KEYS);

  const out = createSafeDict();
  for (const [key, entry] of limited) {
    out[key] = entry;
  }
  return out;
}

function sanitizeLoadedState(raw: unknown, now: number): RememberedUiState | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.updatedAt !== "number" || now - obj.updatedAt > ASSIGNMENT_MEMORY_TTL_MS) {
    return null;
  }

  const style = normalizeStyleValue(obj.style);
  const fillVariation = normalizeFillVariation(obj.fillVariation);

  const rawByKey = createSafeDict();
  if (obj.byKey && typeof obj.byKey === "object") {
    for (const [k, v] of Object.entries(obj.byKey as Record<string, unknown>)) {
      if (v && typeof v === "object") {
        const entry = v as Record<string, unknown>;
        if (
          typeof entry.updatedAt === "number" &&
          now - entry.updatedAt <= ASSIGNMENT_MEMORY_TTL_MS
        ) {
          rawByKey[k] = {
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
    fillVariation,
    scToHat: obj.scToHat === undefined ? true : Boolean(obj.scToHat),
    scToHatAdd: Boolean(obj.scToHatAdd),
    scFromKick: obj.scFromKick === undefined ? true : Boolean(obj.scFromKick),
    scFromSnare: obj.scFromSnare === undefined ? true : Boolean(obj.scFromSnare),
    byKey: pruneRememberedKeys(rawByKey, now),
  };
}

function getStateFilePath(context: ExtensionContext<"1.0.0">): string | null {
  const dir = context.environment.storageDirectory ?? context.environment.tempDirectory;
  if (!dir) return null;
  return path.join(dir, "dnbmaker_state_v6.json");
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
  extraBindings: ExtraMemoryBinding[] = [],
): Promise<void> {
  const now = Date.now();
  const prev = await loadRememberedState(context);
  const byKey = createSafeDict();

  if (prev && prev.byKey) {
    for (const k of Object.keys(prev.byKey)) {
      const entry = prev.byKey[k];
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
    const keys = getSourceKeys(src.trackName, src.baseClipName || src.clipName, src.filePath);
    for (const key of keys) {
      byKey[key] = { role, updatedAt: now };
    }
  }

  for (const extra of extraBindings) {
    const uniqueFiles = Array.from(new Set(extra.filePaths.filter(Boolean)));
    if (uniqueFiles.length === 0) {
      const keys = getSourceKeys(extra.trackName, extra.clipName, "");
      for (const key of keys) {
        byKey[key] = { role: extra.role, updatedAt: now };
      }
    } else {
      for (const fp of uniqueFiles) {
        const keys = getSourceKeys(extra.trackName, extra.clipName, fp);
        for (const key of keys) {
          byKey[key] = { role: extra.role, updatedAt: now };
        }
      }
    }
  }

  const nextState: RememberedUiState = {
    updatedAt: now,
    style: config.style,
    fillVariation: config.fillVariation,
    scToHat: config.scToHat,
    scToHatAdd: config.scToHatAdd,
    scFromKick: config.scFromKick,
    scFromSnare: config.scFromSnare,
    byKey: pruneRememberedKeys(byKey, now),
  };

  inMemoryState = nextState;

  const statePath = getStateFilePath(context);
  if (!statePath) return;

  const serialized = JSON.stringify(nextState);
  const tmpPath = `${statePath}.${process.pid}.${now}.tmp`;
  try {
    await fs.mkdir(path.dirname(statePath), { recursive: true });
    await fs.writeFile(tmpPath, serialized, "utf8");
    try {
      await fs.rename(tmpPath, statePath);
    } catch {
      await fs.writeFile(statePath, serialized, "utf8");
      await fs.unlink(tmpPath).catch(() => undefined);
    }
  } catch {
    await fs.unlink(tmpPath).catch(() => undefined);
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
    if (!hasOwn(state.byKey, key)) continue;
    const entry = state.byKey[key];
    if (entry && now - entry.updatedAt <= ASSIGNMENT_MEMORY_TTL_MS) {
      return normalizeRoleValue(entry.role);
    }
  }
  return null;
}

const HAT_FALSE_POSITIVES = new Set([
  "phat",
  "phatt",
  "phatter",
  "shat",
  "shatter",
  "shattered",
  "that",
  "what",
  "chat",
  "chatter",
  "flat",
  "hatched",
  "hatchet",
  "hatred",
  "manhattan",
]);

const TOM_FALSE_POSITIVES = new Set([
  "custom",
  "customs",
  "bottom",
  "atom",
  "atomic",
  "phantom",
  "stomp",
  "stomper",
  "symptom",
  "automatic",
  "auto",
  "tomorrow",
  "tomato",
  "stomach",
  "anatomy",
  "epitome",
]);

const RIDE_FALSE_POSITIVES = new Set([
  "pride",
  "stride",
  "bride",
  "override",
  "deride",
  "chloride",
  "fluoride",
  "hydride",
  "nitride",
  "oxide",
  "sulfide",
]);

const GENERATED_ROLE_ORDER: DrumRole[] = [
  "Snare Ghost",
  "Hat Add",
  "Tom Add",
  "Kick",
  "Snare",
  "Hat",
  "Ride",
  "Crash",
  "Tom",
];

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

  // Instant match for tracks previously named by this extension (e.g., "Hat Add-ROLLING")
  const trimmedTrackLower = trackName.trim().toLowerCase();
  for (const role of GENERATED_ROLE_ORDER) {
    const roleLower = role.toLowerCase();
    if (trimmedTrackLower === roleLower || trimmedTrackLower.startsWith(`${roleLower}-`)) {
      return tryPick(role);
    }
  }

  const cleanClip = stripBackupPrefix(clipName);
  const combinedRaw = `${trackName} ${cleanClip} ${fileBaseName}`;
  const { normalized, tokens } = normalizeSearchTokens(combinedRaw);
  const tokenSet = new Set(tokens);

  const hasToken = (...candidates: string[]): boolean =>
    candidates.some((c) => tokenSet.has(c));
  const hasPhrase = (...phrases: string[]): boolean =>
    phrases.some((p) => ` ${normalized} `.includes(` ${p} `));

  const hasKickWord =
    hasToken("kick", "kicks", "kik", "bd", "kickdrum", "bassdrum") ||
    hasPhrase("bass drum") ||
    tokens.some((t) => t.includes("kick") || t.endsWith("kik"));

  const hasSnareWord =
    hasToken("snare", "snares", "snr", "sd", "clap", "claps") ||
    tokens.some((t) => t.includes("snare") || t.includes("clap"));

  const hasGhostWord =
    hasToken("ghost", "ghosts", "snareghost", "ghostsnare", "ghostsnr") ||
    hasPhrase("snare ghost", "ghost snare", "ghost hit") ||
    tokens.some((t) => t.includes("ghost"));

  const hasHatWord =
    hasToken("hat", "hats", "hihat", "hihats", "hh", "ch", "oh", "shaker", "shakers") ||
    hasPhrase("hi hat", "closed hat", "open hat") ||
    tokens.some((t) => t.includes("hat") && !HAT_FALSE_POSITIVES.has(t));

  const hasHatAddModifier =
    hasPhrase(
      "hat add",
      "hihat add",
      "hi hat add",
      "open hat",
      "open hihat",
      "open hi hat",
      "hat 2",
      "hihat 2",
    ) ||
    hasToken("openhat", "openhihat", "oh", "hatadd", "hihatadd") ||
    (hasHatWord && hasToken("add", "open", "oh", "2", "alt"));

  const hasTomWord =
    hasToken("tom", "toms", "floortom", "lowtom", "hightom", "midtom", "racktom") ||
    tokens.some(
      (t) =>
        !TOM_FALSE_POSITIVES.has(t) &&
        (t === "tom" || t === "toms" || t.endsWith("tom") || t.endsWith("toms")),
    );

  // Only high/secondary modifiers map to Tom Add; low/floor/mid map to primary Tom
  const hasTomAddModifier =
    hasPhrase("tom add", "tom 2", "high tom", "hi tom", "rack tom") ||
    hasToken("tomadd", "hightom", "hitom", "racktom") ||
    (hasTomWord && hasToken("add", "2", "high", "hi", "rack", "small"));

  const hasRideWord =
    hasToken("ride", "rides", "ridecym", "ridecymbal") ||
    hasPhrase("ride cymbal") ||
    tokens.some((t) => t.includes("ride") && !RIDE_FALSE_POSITIVES.has(t));

  const hasCrashWord =
    hasToken("crash", "crashes", "cymbal", "cymbals", "cym", "crashcym", "crashcymbal") ||
    tokens.some((t) => t.includes("crash") || t.includes("cymbal"));

  const hasPercWord = hasToken(
    "perc",
    "percs",
    "percussion",
    "fill",
    "fills",
    "bongo",
    "bongos",
    "conga",
    "congas",
    "rim",
    "rimshot",
    "woodblock",
    "clave",
    "tamb",
    "tambourine",
  );

  // Compound & specific roles first
  if (hasGhostWord) {
    return tryPick("Snare Ghost");
  }
  if (hasHatAddModifier) {
    return tryPick("Hat Add", "Hat");
  }
  if (hasTomAddModifier) {
    return tryPick("Tom Add", "Tom");
  }

  // Primary core drum roles
  if (hasKickWord) {
    return tryPick("Kick");
  }
  if (hasSnareWord) {
    return tryPick("Snare", "Snare Ghost");
  }
  if (hasHatWord) {
    return tryPick("Hat", "Hat Add");
  }
  if (hasRideWord) {
    return tryPick("Ride");
  }
  if (hasCrashWord) {
    return tryPick("Crash");
  }
  if (hasTomWord) {
    return tryPick("Tom", "Tom Add");
  }
  if (hasPercWord) {
    return tryPick("Tom Add", "Tom");
  }

  return ROLE_DONT_USE;
}
