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
    origStartMarker: number;
    origFilePath: string;
    origWarping: boolean;
    origWarpMode: WarpMode;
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
      config.fillVariation,
      role,
      refKickTimes,
      refSnareTimes,
      config.scToHat,
      config.scToHatAdd,
      config.scFromKick,
      config.scFromSnare,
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
      origStartMarker: source.clip.startMarker,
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
    `D&B Pattern Generator: ${config.style} (${config.bars} bars)`,
    { progress: 0 },
    async (update, abortSignal) => {
      const tempFilesToClean: string[] = [];
      const importedFilesToClean: string[] = [];
      const createdTracks: AudioTrack<"1.0.0">[] = [];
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

          const hasAnyProcessedEvent = plan.events.some((ev, eIdx) => {
            const nextStart =
              eIdx + 1 < plan.events.length ? plan.events[eIdx + 1]!.startTime : totalBeats;
            const limitEnd =
              ev.forceCutAt !== undefined ? Math.min(nextStart, ev.forceCutAt) : nextStart;
            const maxAllowedBeats = Math.max(0.0625, limitEnd - ev.startTime);
            return plan.origDuration > maxAllowedBeats + EPS || Math.abs(ev.gainDb) > EPS;
          });

          const isRawWav = plan.origFilePath.toLowerCase().endsWith(".wav");
          const hasTrimmedStart = plan.origStartMarker > EPS;

          // Keep every hit on a track on the exact same audio pipeline:
          // - Preserve Pitch ON -> render pre-FX once (Warp OFF)
          // - Trimmed startMarker > 0 -> render pre-FX once so hits stay on-grid (Warp OFF)
          // - Non-WAV source with ducking/trimming -> render pre-FX once so pitch never jumps (Warp OFF)
          const usePreFxRender =
            config.preservePitch || hasTrimmedStart || (!isRawWav && hasAnyProcessedEvent);

          let rawSourceWav: Buffer | null = null;
          const loadSourceWav = async (): Promise<Buffer> => {
            if (rawSourceWav) return rawSourceWav;

            if (!usePreFxRender && isRawWav) {
              rawSourceWav = await fs.readFile(plan.origFilePath);
              return rawSourceWav;
            }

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

          const clipIsWarped = usePreFxRender ? false : plan.origWarping;

          for (let eIdx = 0; eIdx < plan.events.length; eIdx++) {
            if (abortSignal.aborted) return;

            const ev = plan.events[eIdx]!;
            const nextStart =
              eIdx + 1 < plan.events.length ? plan.events[eIdx + 1]!.startTime : totalBeats;
            const limitEnd =
              ev.forceCutAt !== undefined ? Math.min(nextStart, ev.forceCutAt) : nextStart;
            const maxAllowedBeats = Math.max(0.0625, limitEnd - ev.startTime);

            const isTrimmed = plan.origDuration > maxAllowedBeats + EPS;
            const finalDuration = isTrimmed ? maxAllowedBeats : plan.origDuration;
            const needsProcessing = usePreFxRender || isTrimmed || Math.abs(ev.gainDb) > EPS;

            if (!needsProcessing) {
              plan.placements.push({
                startTime: ev.startTime,
                duration: finalDuration,
                filePath: plan.origFilePath,
                isWarped: clipIsWarped,
                warpMode: plan.origWarpMode,
                name: plan.source.clipName || plan.role,
              });
              continue;
            }

            const trimKey = isTrimmed ? finalDuration.toFixed(4) : "full";
            const gainKey = ev.gainDb.toFixed(1);
            const cacheKey = `${pIdx}|${trimKey}|${gainKey}|${isTrimmed ? "f3" : "nf"}|${usePreFxRender ? "rfx" : "raw"}`;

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
              isWarped: clipIsWarped,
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

        // Stage 3: Duplicate anchorTrack (bottom-most selected track) and chain-duplicate below it
        await update("Creating tracks...", 68);
        const song = context.application.song;

        const firstDup = await song.duplicateTrack(anchorTrack);
        if (!(firstDup instanceof AudioTrack)) {
          throw new Error("Failed to create audio track below selection.");
        }
        createdTracks.push(firstDup);
        await cleanTrackTemplate(context, firstDup);

        for (let i = 1; i < plans.length; i++) {
          if (abortSignal.aborted) return;
          const prevTrack = createdTracks[i - 1]!;
          const nextDup = await song.duplicateTrack(prevTrack);
          if (!(nextDup instanceof AudioTrack)) {
            throw new Error("Failed to duplicate audio track.");
          }
          createdTracks.push(nextDup);
        }

        if (abortSignal.aborted) return;

        context.withinTransaction(() => {
          for (let i = 0; i < plans.length; i++) {
            createdTracks[i]!.name = plans[i]!.outputTrackName;
          }
        });

        await context.withinTransaction(() =>
          Promise.all(
            plans.flatMap((plan, i) => {
              const targetTrack = createdTracks[i]!;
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
          const targetTrack = createdTracks[i]!;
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
        if (!committed && createdTracks.length > 0) {
          for (const track of createdTracks) {
            await context.application.song.deleteTrack(track).catch(() => undefined);
          }
        }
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

      const orderedSelectedTracks = context.application.song.tracks.filter(
        (t): t is AudioTrack<"1.0.0"> =>
          t instanceof AudioTrack && selectedTrackSet.has(t),
      );

      const anchorTrack = orderedSelectedTracks[orderedSelectedTracks.length - 1];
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
          if (rememberedRole !== ROLE_DONT_USE) {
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

      if (sources.length === 0 || !anchorTrack) return;

      const config = parseDialogConfig(result, sources.length);
      if (!config) return;

      await saveRememberedState(context, sources, config);
      await generatePattern(context, sources, anchorTrack, config);
    })().catch((e) => {
      console.error("dnbmaker error:", e);
      const msg = e instanceof Error ? e.message : String(e);
      void showErrorDialog(context, msg);
    });
  });

  void context.ui
    .registerContextMenuAction(
      "AudioTrack.ArrangementSelection",
      "let's go!",
      "dnbmaker.openDialog",
    )
    .catch((e) => console.error("dnbmaker menu registration error:", e));
}
