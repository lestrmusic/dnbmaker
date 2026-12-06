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

    plans.push({
      source,
      role,
      outputTrackName: `${role}-${config.style}`,
      events,
      origDuration: source.clip.duration,
      origFilePath: source.clip.filePath,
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
      const stagedVariants = new Map<string, string>();
      const importedVariants = new Map<string, string>();
      let committed = false;

      try {
        // Stage 1: Render each source clip pre-FX once before modifying any track
        for (let pIdx = 0; pIdx < plans.length; pIdx++) {
          if (abortSignal.aborted) return;

          const plan = plans[pIdx]!;
          const progress = Math.round((pIdx / plans.length) * 45);
          await update(`Preparing audio: ${plan.outputTrackName}`, progress);

          let renderedSourceWav: Buffer | null = null;
          const loadPreFxWav = async (): Promise<Buffer> => {
            if (renderedSourceWav) return renderedSourceWav;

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

            renderedSourceWav = await fs.readFile(renderedPath);
            return renderedSourceWav;
          };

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

            const trimKey = isTrimmed ? finalDuration.toFixed(4) : "full";
            const gainKey = ev.gainDb.toFixed(1);
            const cacheKey = `${pIdx}|${trimKey}|${gainKey}|${isTrimmed ? "f3" : "nf"}`;

            if (!stagedVariants.has(cacheKey)) {
              const wavBuf = await loadPreFxWav();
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
              name: plan.source.clipName || plan.role,
            });
          }
        }

        if (abortSignal.aborted) return;

        // Stage 2: Import prepared WAV variants into project
        const variantEntries = Array.from(stagedVariants.entries());
        for (let i = 0; i < variantEntries.length; i++) {
          if (abortSignal.aborted) return;

          const [cacheKey, outPath] = variantEntries[i]!;
          const progress = 45 + Math.round((i / Math.max(1, variantEntries.length)) * 20);
          await update(`Importing audio (${i + 1}/${variantEntries.length})...`, progress);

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

        // Stage 3: Replace overlapping clips in [0, totalBeats) on the SAME source tracks
        // and place the generated pattern with Warp OFF (no duplicate/new tracks created).
        for (let i = 0; i < plans.length; i++) {
          if (abortSignal.aborted) return;

          const plan = plans[i]!;
          const targetTrack = plan.source.track;
          const progress = 68 + Math.round((i / plans.length) * 30);
          await update(
            `Building ${plan.outputTrackName} (${plan.placements.length} clips)...`,
            progress,
          );

          const overlappingClips = targetTrack.arrangementClips.filter(
            (c) => c.startTime < totalBeats - EPS && c.endTime > EPS,
          );
          if (overlappingClips.length > 0) {
            await Promise.all(overlappingClips.map((clip) => targetTrack.deleteClip(clip)));
          }

          if (abortSignal.aborted) return;

          const createdClips = await context.withinTransaction(() =>
            Promise.all(
              plan.placements.map((pl) =>
                targetTrack
                  .createAudioClip({
                    filePath: pl.filePath,
                    startTime: pl.startTime,
                    duration: pl.duration,
                    isWarped: false,
                  })
                  .then((clip) => ({ clip, pl })),
              ),
            ),
          );

          context.withinTransaction(() => {
            targetTrack.name = plan.outputTrackName;
            for (const { clip, pl } of createdClips) {
              clip.name = pl.name;
              clip.color = batchColor;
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
      "let's go!",
      "dnbmaker.openDialog",
    )
    .catch((e) => console.error("dnbmaker menu registration error:", e));
}
