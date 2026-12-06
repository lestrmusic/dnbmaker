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
import { decodeWavBuffer, encodeDecodedVariantToWav } from "./audio";
import { buildRolePattern } from "./patterns";
import {
  detectRoleFromText,
  loadRememberedState,
  lookupRememberedRole,
  saveRememberedState,
  stripBackupPrefix,
  type ExtraMemoryBinding,
} from "./state";
import {
  BACKUP_CLIP_PREFIX,
  DIALOG_HEIGHT,
  DIALOG_WIDTH,
  EPS,
  PALETTE_COLORS,
  ROLE_DONT_USE,
  TOTAL_BARS,
  type DecodedAudio,
  type DialogConfig,
  type DrumRole,
  type PatternEvent,
  type ResolvedClipPlacement,
  type SourceTrackInfo,
  type TrackRoleAssignment,
} from "./types";
import { buildDialogUrl, parseDialogConfig, showErrorDialog } from "./ui";

let isCommandRunning = false;

function sanitizeFileName(name: string): string {
  const cleaned = name.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").trim();
  return cleaned.length > 0 ? cleaned.slice(0, 50) : "sample";
}

function isGeneratedClipFile(filePath: string): boolean {
  return Boolean(filePath && path.basename(filePath).toLowerCase().includes("_dnb_"));
}

function formatSourceBarLabel(clip: AudioClip<"1.0.0">): string {
  const barNum = Math.floor(Math.max(0, clip.startTime) / 4) + 1;
  if (clip.name.startsWith(BACKUP_CLIP_PREFIX)) {
    return `Bar ${barNum} · BAK`;
  }
  return clip.muted ? `Bar ${barNum} · Muted` : `Bar ${barNum}`;
}

function isSameClipSpan(
  clip: AudioClip<"1.0.0">,
  startTime: number,
  endTime: number,
  name: string,
): boolean {
  return (
    Math.abs(clip.startTime - startTime) <= EPS &&
    Math.abs(clip.endTime - endTime) <= EPS &&
    clip.name === name
  );
}

async function generatePattern(
  context: ExtensionContext<"1.0.0">,
  sources: SourceTrackInfo[],
  config: DialogConfig,
): Promise<void> {
  const totalBeats = TOTAL_BARS * 4;
  const tempo = context.application.song.tempo;
  const batchColor = PALETTE_COLORS[Math.floor(Math.random() * PALETTE_COLORS.length)]!;
  const runId = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;

  const hasAssignedKick = config.assignments.includes("Kick");
  const hasAssignedSnare =
    config.assignments.includes("Snare") || config.assignments.includes("Snare Layer");

  const refKickTimes =
    config.scFromKick && hasAssignedKick
      ? buildRolePattern(config.style, "Kick", [], [], false, false, false, false).map(
          (e) => e.startTime,
        )
      : [];

  const refSnareTimes =
    config.scFromSnare && hasAssignedSnare
      ? buildRolePattern(config.style, "Snare", [], [], false, false, false, false).map(
          (e) => e.startTime,
        )
      : [];

  const effectiveScFromKick = config.scFromKick && refKickTimes.length > 0;
  const effectiveScFromSnare = config.scFromSnare && refSnareTimes.length > 0;

  interface TrackGenerationPlan {
    source: SourceTrackInfo;
    role: DrumRole;
    outputTrackName: string;
    baseClipName: string;
    events: PatternEvent[];
    origStartTime: number;
    origEndTime: number;
    origClipName: string;
    origDuration: number;
    effectiveDuration: number;
    origFilePath: string;
    preserveExistingTailSource: boolean;
    backupFilePath: string;
    placements: ResolvedClipPlacement[];
  }

  const plans: TrackGenerationPlan[] = [];
  const tracksToClear: SourceTrackInfo[] = [];

  for (let i = 0; i < sources.length; i++) {
    const source = sources[i]!;
    const role = config.assignments[i];

    if (!role || role === ROLE_DONT_USE) {
      if (source.hasGeneratedContent) {
        tracksToClear.push(source);
      }
      continue;
    }

    const events = buildRolePattern(
      config.style,
      role,
      refKickTimes,
      refSnareTimes,
      config.scToHat,
      config.scToHatAdd,
      effectiveScFromKick,
      effectiveScFromSnare,
    );

    if (events.length === 0) {
      if (source.hasGeneratedContent) {
        tracksToClear.push(source);
      }
      continue;
    }

    const baseClipName = source.baseClipName || source.fileBaseName || role;
    const origDuration = Math.max(0.0625, source.clip.endTime - source.clip.startTime);

    plans.push({
      source,
      role,
      outputTrackName: `${role}-${config.style}`,
      baseClipName,
      events,
      origStartTime: source.clip.startTime,
      origEndTime: source.clip.endTime,
      origClipName: source.clip.name,
      origDuration,
      effectiveDuration: origDuration,
      origFilePath: source.clip.filePath,
      preserveExistingTailSource: source.isAtOrAfterPatternEnd,
      backupFilePath: "",
      placements: [],
    });
  }

  if (plans.length === 0 && tracksToClear.length === 0) {
    await showErrorDialog(
      context,
      `No active events to generate for ${config.style} with the selected track roles.`,
    );
    return;
  }

  let fatalError: string | null = null;
  let postMemoryBindings: ExtraMemoryBinding[] = [];

  await context.ui.withinProgressDialog(
    `D&B Pattern Generator: ${config.style} (${TOTAL_BARS} bars)`,
    { progress: 0 },
    async (update, abortSignal) => {
      const tempFilesToClean: string[] = [];
      const importedFilesToClean: string[] = [];
      const stagedVariants = new Map<string, string>();
      const importedVariants = new Map<string, string>();
      let committed = false;

      try {
        // Stage 1: Render each source clip via renderPreFxAudio, decode PCM once,
        // verify non-silent audio, and encode/write all unique variants concurrently.
        for (let pIdx = 0; pIdx < plans.length; pIdx++) {
          if (abortSignal.aborted) return;

          const plan = plans[pIdx]!;
          const progress = Math.round((pIdx / Math.max(1, plans.length)) * 45);
          await update(`Rendering source: ${plan.outputTrackName}`, progress);

          const wasClipMuted = plan.source.clip.muted;
          const wasTrackMuted = plan.source.track.mute;

          if (wasClipMuted || wasTrackMuted) {
            await context.withinTransaction(() => {
              if (wasClipMuted) plan.source.clip.muted = false;
              if (wasTrackMuted) plan.source.track.mute = false;
            });
          }

          let renderedPath: string;
          try {
            renderedPath = await context.resources.renderPreFxAudio(
              plan.source.track,
              plan.origStartTime,
              plan.origEndTime,
            );
          } finally {
            if (wasClipMuted || wasTrackMuted) {
              await context.withinTransaction(() => {
                if (wasClipMuted) plan.source.clip.muted = true;
                if (wasTrackMuted) plan.source.track.mute = true;
              });
            }
          }

          tempFilesToClean.push(renderedPath);

          if (!renderedPath.toLowerCase().endsWith(".wav")) {
            throw new Error(
              "Record File Type must be set to WAV in Live Settings (Settings → Record, Warp & Launch → File Type).",
            );
          }

          if (abortSignal.aborted) return;

          const rawBuf = await fs.readFile(renderedPath);
          const decoded: DecodedAudio = decodeWavBuffer(rawBuf);

          if (decoded.frames === 0 || decoded.peakAmplitude <= 1e-7) {
            throw new Error(
              `Rendered audio for "${plan.source.trackName}" (${plan.source.sourceBarLabel}) is silent. Check that the source clip has audible audio.`,
            );
          }

          if (tempo > 0 && decoded.durationSec > 0) {
            const renderedBeats = (decoded.durationSec * tempo) / 60;
            plan.effectiveDuration = Math.max(0.0625, Math.min(plan.origDuration, renderedBeats));
          }

          const tempDir = context.environment.tempDirectory ?? path.dirname(plan.origFilePath);
          const safeBase = sanitizeFileName(plan.baseClipName);

          interface PendingWrite {
            cacheKey: string;
            outPath: string;
            targetDurationSec?: number;
            gainDb: number;
            applyFadeOut3ms: boolean;
          }

          const pendingWrites: PendingWrite[] = [];
          const queuedKeys = new Set<string>();

          const queueVariant = (
            cacheKey: string,
            tag: string,
            targetDurationSec: number | undefined,
            gainDb: number,
            applyFadeOut3ms: boolean,
          ): void => {
            if (stagedVariants.has(cacheKey) || queuedKeys.has(cacheKey)) return;
            queuedKeys.add(cacheKey);
            const outName = `${safeBase}_dnb_${tag}_${runId}_${stagedVariants.size + pendingWrites.length}.wav`;
            const outPath = path.join(tempDir, outName);
            pendingWrites.push({
              cacheKey,
              outPath,
              targetDurationSec,
              gainDb,
              applyFadeOut3ms,
            });
          };

          // Only create a new [BAK] WAV if the source did NOT already sit at bar 17+
          if (!plan.preserveExistingTailSource) {
            const backupCacheKey = `${pIdx}|full|0.0|nf`;
            queueVariant(backupCacheKey, "bak", undefined, 0, false);
            plan.backupFilePath = backupCacheKey;
          }

          for (let eIdx = 0; eIdx < plan.events.length; eIdx++) {
            const ev = plan.events[eIdx]!;
            const nextStart =
              eIdx + 1 < plan.events.length ? plan.events[eIdx + 1]!.startTime : totalBeats;
            const limitEnd =
              ev.forceCutAt !== undefined ? Math.min(nextStart, ev.forceCutAt) : nextStart;
            const maxAllowedBeats = Math.max(0.0625, limitEnd - ev.startTime);

            const isTrimmed = plan.effectiveDuration > maxAllowedBeats + EPS;
            const finalDuration = isTrimmed ? maxAllowedBeats : plan.effectiveDuration;

            const trimKey = isTrimmed ? finalDuration.toFixed(4) : "full";
            const gainKey = ev.gainDb.toFixed(1);
            const cacheKey = `${pIdx}|${trimKey}|${gainKey}|${isTrimmed ? "f3" : "nf"}`;

            const targetDurationSec =
              isTrimmed && tempo > 0 ? (finalDuration * 60) / tempo : undefined;

            queueVariant(
              cacheKey,
              `${trimKey}_${gainKey}db`,
              targetDurationSec,
              ev.gainDb,
              isTrimmed,
            );

            plan.placements.push({
              startTime: ev.startTime,
              duration: finalDuration,
              filePath: cacheKey,
              name: plan.baseClipName,
            });
          }

          if (abortSignal.aborted) return;

          await Promise.all(
            pendingWrites.map(async (job) => {
              const wavBytes = encodeDecodedVariantToWav(decoded, {
                targetDurationSec: job.targetDurationSec,
                gainDb: job.gainDb,
                applyFadeOut3ms: job.applyFadeOut3ms,
              });
              await fs.writeFile(job.outPath, wavBytes);
              tempFilesToClean.push(job.outPath);
              stagedVariants.set(job.cacheKey, job.outPath);
            }),
          );
        }

        if (abortSignal.aborted) return;

        // Stage 2: Import unique prepared WAV variants into the Live project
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
          if (plan.backupFilePath) {
            const importedBackup = importedVariants.get(plan.backupFilePath);
            if (importedBackup) plan.backupFilePath = importedBackup;
          }
          for (const pl of plan.placements) {
            const imported = importedVariants.get(pl.filePath);
            if (imported) pl.filePath = imported;
          }
        }

        // Stage 3A: Clear old generated patterns on tracks switched to DON'T USE (preserving bar 17+ [BAK])
        for (let i = 0; i < tracksToClear.length; i++) {
          if (abortSignal.aborted) return;

          const src = tracksToClear[i]!;
          const oldPatternClips = src.track.arrangementClips.filter(
            (c) => c.startTime < totalBeats - EPS && c.endTime > EPS,
          );
          if (oldPatternClips.length > 0) {
            await update(`Clearing ${src.trackName}...`, 66);
            await context.withinTransaction(() =>
              Promise.all(oldPatternClips.map((clip) => src.track.deleteClip(clip))),
            );
          }
        }

        // Stage 3B: Place 16-bar patterns on the SAME tracks; preserve bar 17+ source clip untouched
        for (let i = 0; i < plans.length; i++) {
          if (abortSignal.aborted) return;

          const plan = plans[i]!;
          const targetTrack = plan.source.track;
          const progress = 68 + Math.round((i / Math.max(1, plans.length)) * 30);
          await update(
            `Building ${plan.outputTrackName} (${plan.placements.length} clips)...`,
            progress,
          );

          const clipsToRemove = targetTrack.arrangementClips.filter((c) => {
            const overlapsPattern = c.startTime < totalBeats - EPS && c.endTime > EPS;
            const isOldBackup = c.name.startsWith(BACKUP_CLIP_PREFIX);
            const isPreservedSource =
              plan.preserveExistingTailSource &&
              isSameClipSpan(c, plan.origStartTime, plan.origEndTime, plan.origClipName);

            if (isPreservedSource) return false;
            return overlapsPattern || isOldBackup;
          });

          if (clipsToRemove.length > 0) {
            await context.withinTransaction(() =>
              Promise.all(clipsToRemove.map((clip) => targetTrack.deleteClip(clip))),
            );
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

          let createdBackupClip: AudioClip<"1.0.0"> | null = null;
          if (!plan.preserveExistingTailSource && plan.backupFilePath) {
            createdBackupClip = await context.withinTransaction(() =>
              targetTrack.createAudioClip({
                filePath: plan.backupFilePath,
                startTime: totalBeats,
                duration: plan.effectiveDuration,
                isWarped: false,
              }),
            );
          }

          await context.withinTransaction(() => {
            targetTrack.name = plan.outputTrackName;
            for (const { clip, pl } of createdClips) {
              clip.name = pl.name;
              clip.color = batchColor;
            }
            if (createdBackupClip) {
              createdBackupClip.name = `${BACKUP_CLIP_PREFIX}${plan.baseClipName}`;
              createdBackupClip.muted = true;
            } else if (plan.preserveExistingTailSource && !plan.source.clip.muted) {
              plan.source.clip.muted = true;
            }
          });
        }

        postMemoryBindings = plans.map((plan) => ({
          trackName: plan.outputTrackName,
          clipName: plan.baseClipName,
          filePaths: plan.backupFilePath
            ? [plan.origFilePath, plan.backupFilePath]
            : [plan.origFilePath],
          role: plan.role,
        }));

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

  if (postMemoryBindings.length > 0) {
    saveRememberedState(sources, config, postMemoryBindings);
  }

  if (fatalError) {
    await showErrorDialog(context, fatalError);
  }
}

export function activate(activation: ActivationContext): void {
  const context = initialize(activation, "1.0.0");

  context.commands.registerCommand("dnbmaker.openDialog", (arg: unknown) => {
    if (isCommandRunning) return;
    isCommandRunning = true;

    void (async () => {
      try {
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

        const savedState = loadRememberedState();
        const patternEndBeats = TOTAL_BARS * 4;

        interface PendingSource {
          track: AudioTrack<"1.0.0">;
          clip: AudioClip<"1.0.0">;
          trackName: string;
          clipName: string;
          baseClipName: string;
          fileBaseName: string;
          filePath: string;
          sourceBarLabel: string;
          isAtOrAfterPatternEnd: boolean;
          hasGeneratedContent: boolean;
          rememberedRole: TrackRoleAssignment | null;
        }

        const pending: PendingSource[] = [];
        const usedRoles = new Set<DrumRole>();

        for (const track of orderedSelectedTracks) {
          const allValidAudioClips = track.arrangementClips
            .filter(
              (c): c is AudioClip<"1.0.0"> => c instanceof AudioClip && c.duration > EPS,
            )
            .sort((a, b) => a.startTime - b.startTime);

          const clipsAfterPattern = allValidAudioClips.filter(
            (c) => c.startTime >= patternEndBeats - EPS,
          );
          const unmutedAfterPattern = clipsAfterPattern.filter((c) => !c.muted);
          const activeClips = allValidAudioClips.filter((c) => !c.muted);

          const chosenClip =
            unmutedAfterPattern[0] ??
            clipsAfterPattern[0] ??
            activeClips[0] ??
            allValidAudioClips[0];

          if (!chosenClip) continue;

          const filePath = chosenClip.filePath ?? "";
          const fileBaseName = filePath ? path.basename(filePath, path.extname(filePath)) : "";
          const baseClipName = stripBackupPrefix(chosenClip.name) || fileBaseName;
          const isAtOrAfterPatternEnd = chosenClip.startTime >= patternEndBeats - EPS;

          const hasGeneratedContent =
            clipsAfterPattern.some((c) => c.name.startsWith(BACKUP_CLIP_PREFIX)) ||
            allValidAudioClips.some(
              (c) =>
                c.startTime < patternEndBeats - EPS &&
                isGeneratedClipFile(c.filePath ?? ""),
            );

          const rememberedRole = lookupRememberedRole(
            savedState,
            track.name,
            baseClipName,
            filePath,
          );

          if (rememberedRole && rememberedRole !== ROLE_DONT_USE) {
            usedRoles.add(rememberedRole);
          }

          pending.push({
            track,
            clip: chosenClip,
            trackName: track.name,
            clipName: chosenClip.name,
            baseClipName,
            fileBaseName,
            filePath,
            sourceBarLabel: formatSourceBarLabel(chosenClip),
            isAtOrAfterPatternEnd,
            hasGeneratedContent,
            rememberedRole,
          });
        }

        const sources: SourceTrackInfo[] = pending.map((item, idx) => {
          const suggestedRole =
            item.rememberedRole ??
            detectRoleFromText(item.trackName, item.baseClipName, item.fileBaseName, usedRoles);

          return {
            index: idx,
            track: item.track,
            clip: item.clip,
            trackName: item.trackName,
            clipName: item.clipName,
            baseClipName: item.baseClipName,
            fileBaseName: item.fileBaseName,
            filePath: item.filePath,
            sourceBarLabel: item.sourceBarLabel,
            isAtOrAfterPatternEnd: item.isAtOrAfterPatternEnd,
            hasGeneratedContent: item.hasGeneratedContent,
            suggestedRole,
          };
        });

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

        saveRememberedState(sources, config);
        await generatePattern(context, sources, config);
      } catch (e) {
        console.error("dnbmaker error:", e);
        const msg = e instanceof Error ? e.message : String(e);
        void showErrorDialog(context, msg);
      } finally {
        isCommandRunning = false;
      }
    })();
  });

  void context.ui
    .registerContextMenuAction(
      "AudioTrack.ArrangementSelection",
      "let's go!",
      "dnbmaker.openDialog",
    )
    .catch((e) => console.error("dnbmaker menu registration error:", e));
}
