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
} from "@ableton-extensions/sdk";
import { processWavBuffer } from "./audio";
import { buildRolePattern } from "./patterns";
import {
  detectRoleFromText,
  loadRememberedState,
  lookupRememberedRole,
  saveRememberedState,
} from "./state";
import {
  DIALOG_HEIGHT,
  DIALOG_WIDTH,
  EPS,
  PALETTE_COLORS,
  ROLE_DONT_USE,
  type DialogConfig,
  type DrumRole,
  type PatternEvent,
  type ResolvedClipPlacement,
  type SourceTrackInfo,
  type TrackRoleAssignment,
} from "./types";
import { buildDialogUrl, parseDialogConfig, showErrorDialog } from "./ui";

function sanitizeFileName(name: string): string {
  const cleaned = name.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").trim();
  return cleaned.length > 0 ? cleaned.slice(0, 50) : "sample";
}

async function cleanTrackTemplate(
  context: ExtensionContext<"1.0.0">,
  track: AudioTrack<"1.0.0">,
): Promise<void> {
  const devices = [...track.devices];
  const arrangementClips = [...track.arrangementClips];
  const filledSlots = track.clipSlots.filter((slot) => slot.clip !== null);

  await Promise.all([
    ...devices.map((dev) => track.deleteDevice(dev)),
    ...arrangementClips.map((clip) => track.deleteClip(clip)),
    ...filledSlots.map((slot) => slot.deleteClip()),
  ]);

  context.withinTransaction(() => {
    track.mute = false;
    track.solo = false;
    track.arm = false;
  });
}

async function generatePattern(
  context: ExtensionContext<"1.0.0">,
  sources: SourceTrackInfo[],
  anchorTrack: AudioTrack<"1.0.0">,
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
    placements: ResolvedClipPlacement[];
  }

  const plans: TrackGenerationPlan[] = [];
  for (let i = 0; i < sources.length; i++) {
    const role = config.assignments[i];
    if (!role || role === ROLE_DONT_USE) continue;

    const source = sources[i]!;
    const events = buildRolePattern(
      config.style,
      config.bars,
      fillBars,
