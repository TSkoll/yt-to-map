import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { unzipSync } from "fflate";
import { DEFAULT_LIMITS, loadManifest } from "../constants";
import {
  MODE_IDS,
  MODE_LABELS,
  type DescriptorRef,
  type GenerateRequest,
  type GenerateResult,
  type MapStats,
  type PluginConfig,
  type ResolvedSettings,
  type SongMetadata,
} from "../types";
import {
  copyFileEnsured,
  ensureDir,
  sanitizePathComponent,
  timestampId,
  writeJsonAtomic,
  randomId,
} from "../util/fs";
import { acquireLock, LockBusyError } from "../util/lock";
import { runtimeLayout, type RuntimeLayout } from "../util/paths";
import { runCommand, tailLines } from "../util/process";
import { ProgressReporter, type ProgressFn } from "../util/progress";
import { buildHydraArgs } from "./hydra";
import { readPreferencesFile } from "./preferences";
import { checkEnvironment, checkRuntimeReady, runtimePythonEnv } from "./runtime";
import { getDescriptor } from "./catalog";
import { resolveSettings, formatDifficulty, SettingsError } from "./settings";
import { resolveSource, SourceError } from "./source";
import { defaultYearIfUnknown, validateGenerateRequest } from "./validation";
import { BUNDLED_PYTHON_DIR } from "../constants";

export class GenerateError extends Error {
  constructor(
    message: string,
    public readonly logPath?: string,
    public readonly jobDir?: string,
  ) {
    super(message);
    this.name = "GenerateError";
  }
}

export interface GenerateMapOptions {
  config: PluginConfig;
  locationDir: string;
  progress?: ProgressFn;
  signal?: AbortSignal;
}

interface RunInferenceResult {
  cancelled: boolean;
  descriptorWarnings: string[];
  inferenceNotes: string[];
  exitCode: number | null;
  stderrTail: string;
}

function parseMarkerJson<T>(text: string, marker: string): T | undefined {
  const line = text
    .split(/\r?\n/)
    .reverse()
    .find((candidate) => candidate.trim().startsWith(marker));
  if (!line) return undefined;
  try {
    return JSON.parse(line.trim().slice(marker.length)) as T;
  } catch {
    return undefined;
  }
}

function uniqueDirectory(root: string, stem: string): string {
  let candidate = path.join(root, stem);
  let counter = 2;
  while (existsSync(candidate)) {
    candidate = path.join(root, `${stem} (${counter})`);
    counter += 1;
  }
  mkdirSync(candidate, { recursive: true });
  return candidate;
}

function findArtifact(outputDir: string, extension: ".osz" | ".osu"): string | undefined {
  const matches = readdirSync(outputDir)
    .filter((name) => name.toLowerCase().endsWith(extension))
    .map((name) => path.join(outputDir, name))
    .filter((file) => {
      try {
        return statSync(file).isFile() && statSync(file).size > 0;
      } catch {
        return false;
      }
    })
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  return matches[0];
}

function buildInferenceArgs(settings: ResolvedSettings, audioPath: string, outDir: string, title: string, artist: string, backgroundPath: string | undefined, previewTime: number | undefined, year: number) {
  return buildHydraArgs({
    settings,
    audioPath,
    outputPath: outDir,
    title,
    artist,
    backgroundPath,
    previewTime,
    year,
  });
}

async function runInference(
  layout: RuntimeLayout,
  manifestVersion: string,
  env: NodeJS.ProcessEnv,
  hydraArgs: string[],
  logPath: string,
  progress: ProgressReporter,
  signal?: AbortSignal,
): Promise<RunInferenceResult> {
  const descriptorWarnings: string[] = [];
  const inferenceNotes: string[] = [];
  let lastPct = -1;
  let lastPctAt = 0;

  await progress.update("Generating beatmap with Mapperatorinator", { model: manifestVersion }, true);

  const result = await runCommand({
    command: layout.pythonPath,
    args: ["-X", "utf8", "inference.py", ...hydraArgs],
    cwd: layout.mapperatorinatorDir,
    env,
    signal,
    logFile: logPath,
    logHeader: `Mapperatorinator inference (model ${manifestVersion})`,
    timeoutMs: undefined,
    maxCaptureBytes: 512 * 1024,
    onLine: (line) => {
      const clean = line.trim();
      if (!clean) return;
      const missing = /Descriptor class (.+?) not found\. Skipping\./i.exec(clean);
      if (missing) {
        const warning = `Mapperatorinator did not recognize descriptor "${missing[1]}"; it was skipped by the model.`;
        if (!descriptorWarnings.includes(warning)) descriptorWarnings.push(warning);
      }
      if (/Mapper class .+ not found/i.test(clean)) {
        const warning = "Mapperatorinator did not recognize the requested mapper ID; it likely fell back to the default mapper style.";
        if (!descriptorWarnings.includes(warning)) descriptorWarnings.push(warning);
      }
      if (/Using (?:CUDA|MPS|CPU)/i.test(clean) || /Using Flash Attention/i.test(clean) || /Using base model/i.test(clean)) {
        if (!inferenceNotes.includes(clean)) inferenceNotes.push(clean);
      }
      const pctMatch = /(\d{1,3})%\|/.exec(clean);
      if (pctMatch) {
        const pct = Math.min(100, Number(pctMatch[1]));
        const now = Date.now();
        if (pct !== lastPct && (now - lastPctAt > 1200 || pct === 100)) {
          lastPct = pct;
          lastPctAt = now;
          const stage = /timing/i.test(clean) ? "Generating timing" : "Generating beatmap";
          void progress.update(`${stage} ${pct}%`, { percent: pct });
        }
      } else if (/Downloading.*\.(?:safetensors|json|bin)/i.test(clean) || /Fetching \d+ files/i.test(clean)) {
        void progress.update("Downloading Mapperatorinator model weights (first run only)", {}, false);
      }
    },
  });

  return {
    cancelled: result.cancelled,
    descriptorWarnings,
    inferenceNotes,
    exitCode: result.code,
    stderrTail: result.combinedTail,
  };
}

async function inspectMap(
  layout: RuntimeLayout,
  env: NodeJS.ProcessEnv,
  osuPath: string,
  oszPath: string,
  signal?: AbortSignal,
): Promise<MapStats> {
  const script = path.join(BUNDLED_PYTHON_DIR, "inspect_map.py");
  const result = await runCommand({
    command: layout.pythonPath,
    args: ["-X", "utf8", script, "--osu", osuPath, "--osz", oszPath],
    cwd: layout.mapperatorinatorDir,
    env,
    signal,
    timeoutMs: 120000,
    maxCaptureBytes: 256 * 1024,
  });
  const parsed = parseMarkerJson<Record<string, unknown>>(result.stdout, "MAP_JSON=");
  if (!parsed) {
    return {
      starRating: null,
      maxCombo: null,
      mode: null,
      title: null,
      artist: null,
      creator: null,
      version: null,
      tags: null,
      bpmMin: null,
      bpmMax: null,
      lengthSeconds: null,
      hitObjectCount: null,
      circleCount: null,
      sliderCount: null,
      spinnerCount: null,
      holdNoteCount: null,
      zip: { valid: false, entries: 0, hasOsu: false, hasAudio: false, hasBackground: false, error: "map inspector failed" },
      starRatingError: tailLines(result.combinedTail, 4) || "map inspector produced no output",
    };
  }
  const num = (key: string): number | null => {
    const value = parsed[key];
    return typeof value === "number" && Number.isFinite(value) ? value : null;
  };
  const text = (key: string): string | null => (typeof parsed[key] === "string" ? (parsed[key] as string) : null);
  const zipRaw = (parsed.zip ?? {}) as Record<string, unknown>;
  return {
    starRating: num("starRating"),
    maxCombo: num("maxCombo"),
    mode: text("mode"),
    title: text("title"),
    artist: text("artist"),
    creator: text("creator"),
    version: text("version"),
    tags: text("tags"),
    bpmMin: num("bpmMin"),
    bpmMax: num("bpmMax"),
    lengthSeconds: num("lengthSeconds"),
    hitObjectCount: num("hitObjectCount"),
    circleCount: num("circleCount"),
    sliderCount: num("sliderCount"),
    spinnerCount: num("spinnerCount"),
    holdNoteCount: num("holdNoteCount"),
    zip: {
      valid: Boolean(zipRaw.valid),
      entries: typeof zipRaw.entries === "number" ? zipRaw.entries : 0,
      hasOsu: Boolean(zipRaw.hasOsu),
      hasAudio: Boolean(zipRaw.hasAudio),
      hasBackground: Boolean(zipRaw.hasBackground),
      ...(typeof zipRaw.error === "string" ? { error: zipRaw.error } : {}),
    },
    ...(text("starRatingError") ? { starRatingError: text("starRatingError") as string } : {}),
  };
}

/**
 * Run the complete generation pipeline. All validation happens before expensive downloads where possible.
 */
export async function generateMap(rawInput: unknown, options: GenerateMapOptions): Promise<GenerateResult> {
  const started = Date.now();
  const { config, locationDir, signal } = options;
  const progress = new ProgressReporter(options.progress, 1000);

  const validation = validateGenerateRequest(rawInput);
  if (!validation.value || validation.errors.length) {
    throw new GenerateError(`Invalid generation request: ${validation.errors.join(" ")}`);
  }
  const request: GenerateRequest = validation.value;
  const warnings: string[] = [...validation.warnings];

  const manifest = loadManifest();
  const layout = runtimeLayout(config.dataDir);

  // Resolve settings/preferences/style before touching the network or GPU.
  let snapshot;
  try {
    snapshot = readPreferencesFile(layout.preferencesPath);
  } catch (error) {
    throw new GenerateError(error instanceof Error ? error.message : String(error));
  }
  let resolved;
  try {
    resolved = resolveSettings({ request, config, prefs: snapshot, locationDir });
  } catch (error) {
    if (error instanceof SettingsError) throw new GenerateError(error.message);
    throw error;
  }
  const settings = resolved.settings;
  warnings.push(...resolved.warnings);

  const envCheck = checkEnvironment(layout, config);
  const readiness = checkRuntimeReady(layout, manifest, envCheck.gpuBackend);
  if (!readiness.ready) {
    throw new GenerateError(`Runtime is not ready: ${readiness.reason ?? "Run osu_setup."}`);
  }
  if (!envCheck.ffmpeg || !envCheck.ffprobe) {
    throw new GenerateError(
      "ffmpeg and ffprobe are required to generate maps. Install ffmpeg on PATH or configure ffmpegPath/ffprobePath in plugin options.",
    );
  }
  if (!envCheck.gpuBackend) {
    const gpuIssues = envCheck.issues.filter((issue) => issue.includes("GPU") || issue.toLowerCase().includes("backend"));
    throw new GenerateError(
      `No supported GPU backend is available for generation${gpuIssues.length ? `: ${gpuIssues.join(" ")}` : ". Run osu_status and osu_setup."}`,
    );
  }
  const env = runtimePythonEnv(layout, envCheck, manifest);

  let lock;
  try {
    lock = acquireLock(layout.operationLockPath, "generation");
  } catch (error) {
    if (error instanceof LockBusyError) throw new GenerateError(error.message);
    throw error;
  }

  const jobId = `${timestampId()}_${randomId(3)}`;
  const jobDir = path.join(layout.jobsDir, jobId);
  const logPath = path.join(jobDir, "generation.log");
  const outputPath = path.join(jobDir, "output");
  ensureDir(jobDir);
  ensureDir(outputPath);

  try {
    writeJsonAtomic(path.join(jobDir, "request.json"), {
      createdAt: new Date().toISOString(),
      rawInput,
      profile: resolved.profileName,
      activeProfile: snapshot.validation.activeProfile,
    });

    await progress.update("Resolving audio source", {}, true);
    let source;
    try {
      source = await resolveSource({
        source: request.source,
        config,
        layout,
        envCheck,
        locationDir,
        jobDir,
        includeThumbnail: settings.thumbnail,
        backgroundImage: request.backgroundImage,
        progress: options.progress,
        signal,
      });
    } catch (error) {
      if (signal?.aborted) throw new GenerateError("Generation was cancelled.", logPath, jobDir);
      if (error instanceof SourceError) throw new GenerateError(error.message, logPath, jobDir);
      throw error;
    }
    warnings.push(...source.warnings);

    // Final song metadata: explicit overrides > YouTube/local derivation.
    const title = request.title ?? source.metadata.title;
    const artist = request.artist ?? source.metadata.artist;
    let year = settings.year;
    if (year === undefined) {
      year = defaultYearIfUnknown(source.metadata.yearHint);
      settings.year = year;
      settings.sources.year = source.metadata.yearHint ? "derived" : "built-in";
    }

    const finalMetadata: SongMetadata = {
      ...source.metadata,
      title,
      artist,
    };

    const hydra = buildInferenceArgs(
      settings,
      source.audioPath,
      outputPath,
      title,
      artist,
      source.backgroundPath,
      request.previewTime,
      year,
    );

    const effectiveSettings = {
      song: finalMetadata,
      settings,
      hydraOverrides: hydra.overrides,
      hydraArgs: hydra.args,
      profile: resolved.profileName,
      resolvedAt: new Date().toISOString(),
    };
    const effectivePath = path.join(jobDir, "effective-settings.json");
    writeJsonAtomic(effectivePath, effectiveSettings);

    let inference: RunInferenceResult;
    try {
      inference = await runInference(
        layout,
        manifest.mapperatorinator.modelVersion,
        env,
        hydra.args,
        logPath,
        progress,
        signal,
      );
    } catch (error) {
      if (signal?.aborted) throw new GenerateError("Generation was cancelled.", logPath, jobDir);
      throw new GenerateError(error instanceof Error ? error.message : String(error), logPath, jobDir);
    }
    for (const w of inference.descriptorWarnings) warnings.push(w);
    if (inference.cancelled) {
      throw new GenerateError("Generation was cancelled. Partial files remain in the job folder.", logPath, jobDir);
    }
    if (inference.exitCode !== 0) {
      let detail = tailLines(inference.stderrTail, 14);
      let hint = "";
      if (/out of memory|OutOfMemory|CUDA error: out of memory|HIP.*out of memory/i.test(inference.stderrTail)) {
        hint = " The GPU ran out of memory; close other GPU applications and retry.";
      } else if (/CUDA is not available|Found no NVIDIA driver|Torch not compiled with CUDA/i.test(inference.stderrTail)) {
        hint = " PyTorch could not use CUDA. Run osu_setup with repair: true and check the NVIDIA driver.";
      } else if (/HIP error|ROCm|Torch not compiled with (?:CUDA|ROCm)|no ROCm-capable device/i.test(inference.stderrTail)) {
        hint =
          " PyTorch could not use ROCm. Run osu_setup with repair: true and check that the amdgpu kernel driver exposes a supported GPU and /dev/kfd is accessible.";
      }
      throw new GenerateError(
        `Mapperatorinator failed (exit code ${inference.exitCode ?? "unknown"}).${hint}${detail ? `\n${detail}` : ""}\nFull log: ${logPath}`,
        logPath,
        jobDir,
      );
    }

    const generatedOsz = findArtifact(outputPath, ".osz");
    let generatedOsu = findArtifact(outputPath, ".osu");
    if (!generatedOsz) {
      throw new GenerateError(
        `Mapperatorinator exited successfully but did not produce an .osz output. Check ${logPath}.`,
        logPath,
        jobDir,
      );
    }
    if (!generatedOsu) {
      // With export_osz=true, upstream writes only the .osz archive. Extract the .osu from it so we
      // can compute the real star rating and provide a loose .osu copy alongside the archive.
      try {
        const entries = unzipSync(new Uint8Array(readFileSync(generatedOsz)));
        const osuEntry = Object.entries(entries).find(([name]) => name.toLowerCase().endsWith(".osu"));
        if (!osuEntry) throw new Error("the archive contains no .osu entry");
        generatedOsu = path.join(outputPath, "generated.osu");
        writeFileSync(generatedOsu, Buffer.from(osuEntry[1]));
      } catch (error) {
        throw new GenerateError(
          `Mapperatorinator produced an .osz but its .osu entry could not be extracted (${error instanceof Error ? error.message : String(error)}). Check ${logPath}.`,
          logPath,
          jobDir,
        );
      }
    }

    await progress.update("Verifying map and copying output", {}, true);
    // Keep folder + file name short enough to stay below legacy Windows path limits.
    const stem = sanitizePathComponent(`${artist} - ${title}`, "osu-map", 64);
    const mapFolder = uniqueDirectory(settings.outputDir, stem);
    const displayVersion = settings.version.replace(/^\s+|\s+$/g, "");
    const fileStem = sanitizePathComponent(
      `${artist} - ${title} (${settings.creator}) [${displayVersion}]`,
      "osu-map",
      104,
    );
    const finalOsz = path.join(mapFolder, `${fileStem}.osz`);
    const finalOsu = path.join(mapFolder, `${fileStem}.osu`);
    copyFileEnsured(generatedOsz, finalOsz);
    copyFileEnsured(generatedOsu, finalOsu);

    let stats: MapStats;
    try {
      stats = await inspectMap(layout, env, generatedOsu, finalOsz, signal);
    } catch (error) {
      if (signal?.aborted) throw new GenerateError("Generation was cancelled while verifying the map.", logPath, jobDir);
      stats = {
        starRating: null,
        maxCombo: null,
        mode: null,
        title: null,
        artist: null,
        creator: null,
        version: null,
        tags: null,
        bpmMin: null,
        bpmMax: null,
        lengthSeconds: null,
        hitObjectCount: null,
        circleCount: null,
        sliderCount: null,
        spinnerCount: null,
        holdNoteCount: null,
        zip: { valid: false, entries: 0, hasOsu: false, hasAudio: false, hasBackground: false },
        starRatingError: error instanceof Error ? error.message : String(error),
      };
    }

    if (!stats.zip.valid) {
      warnings.push(
        `The generated .osz archive failed validation${stats.zip.error ? ` (${stats.zip.error})` : ""}. The .osu copy is still available at ${finalOsu}.`,
      );
    }
    if (source.backgroundPath && !stats.zip.hasBackground) {
      warnings.push("A background image was requested, but it was not found inside the generated .osz archive.");
    }
    if (stats.starRating === null) {
      warnings.push(
        `Could not calculate the actual star rating${stats.starRatingError ? `: ${stats.starRatingError}` : ""}. The target was ${formatDifficulty(settings.difficulty)}★.`,
      );
    } else {
      const difference = Math.abs(stats.starRating - settings.difficulty);
      if (difference >= DEFAULT_LIMITS.starRatingMismatchWarning) {
        warnings.push(
          `The actual star rating (${stats.starRating.toFixed(2)}★) differs notably from the target (${formatDifficulty(settings.difficulty)}★). ` +
            `You can regenerate with a different seed or adjust the target if needed.`,
        );
      }
    }

    for (const note of inference.inferenceNotes) {
      if (/Using CPU/i.test(note)) warnings.push(`Mapperatorinator reported: ${note}`);
    }
    const missingTags = stats.tags && !/ai-generated/i.test(stats.tags);
    if (missingTags) warnings.push("The generated .osu metadata does not contain the expected ai-generated tag; check the generation log.");

    // Enrich labels/descriptions/modes from the catalog and style resolution for the final report.
    const enrichedDescriptors = enrichDescriptorRefs(settings.descriptors, settings, request, false);
    const enrichedNegatives = enrichDescriptorRefs(settings.negativeDescriptors, settings, request, true);

    const elapsedSeconds = Math.round((Date.now() - started) / 1000);
    const result: GenerateResult = {
      ok: true,
      oszPath: finalOsz,
      osuPath: finalOsu,
      outputDir: mapFolder,
      jobDir,
      logPath,
      elapsedSeconds,
      song: {
        ...finalMetadata,
        creator: settings.creator,
        version: settings.version,
        yearStyle: year,
      },
      settings: {
        mode: settings.mode,
        modeId: MODE_IDS[settings.mode],
        targetStarRating: settings.difficulty,
        actualStarRating: stats.starRating,
        keycount: settings.mode === "mania" ? (settings.keycount ?? 4) : undefined,
        cfgScale: settings.cfgScale,
        seed: settings.seed,
        hitsounded: settings.hitsounded,
        yearStyle: year,
        mapperId: settings.mapperId,
        circleSize: settings.circleSize,
        sliderMultiplier: settings.sliderMultiplier,
        hpDrainRate: settings.hpDrainRate,
        overallDifficulty: settings.overallDifficulty,
        approachRate: settings.approachRate,
        sliderTickRate: settings.sliderTickRate,
        holdNoteRatio: settings.holdNoteRatio,
        scrollSpeedRatio: settings.scrollSpeedRatio,
        temperature: settings.temperature,
        topP: settings.topP,
        superTiming: settings.superTiming,
      },
      style: {
        raw: request.style,
        descriptors: enrichedDescriptors,
        negativeDescriptors: enrichedNegatives,
        sources: {
          descriptors: settings.sources.descriptors,
          negativeDescriptors: settings.sources.negativeDescriptors,
          cfgScale: settings.sources.cfgScale,
          mapperId: settings.sources.mapperId ?? "built-in",
        },
        warnings: [],
      },
      map: stats,
      provenance: { ...settings.sources },
      artifacts: {
        resultJson: path.join(jobDir, "result.json"),
        requestJson: path.join(jobDir, "request.json"),
        effectiveSettingsJson: effectivePath,
        log: logPath,
      },
      warnings,
      disclosure:
        "This beatmap was generated with AI assistance using Mapperatorinator V32. Disclose AI use when sharing or submitting it.",
    };

    writeJsonAtomic(result.artifacts.resultJson, result);
    await progress.update("Map generated successfully", { oszPath: finalOsz }, true);
    return result;
  } finally {
    lock.release();
  }
}

function enrichDescriptorRefs(
  names: string[],
  settings: ResolvedSettings,
  request: GenerateRequest,
  negative: boolean,
): DescriptorRef[] {
  const styleRefs = negative ? settings.style?.negativeDescriptors ?? [] : settings.style?.descriptors ?? [];
  const explicitList = negative ? request.negativeDescriptors : request.descriptors;
  return names.map((name) => {
    const info = getDescriptor(name);
    const explicit = explicitList?.some((d) => d.trim().toLowerCase() === name.trim().toLowerCase());
    const styleRef = styleRefs.find((ref) => ref.name === name);
    let source: string;
    if (styleRef) source = explicit ? "request+style" : "style";
    else source = explicit ? "explicit" : (negative ? settings.sources.negativeDescriptors : settings.sources.descriptors);
    return {
      name,
      label: info?.label ?? (name.split("/").slice(1).join("/").trim() || name),
      group: info?.group ?? name.split("/")[0],
      description: info ? (info.descriptions[settings.mode] || info.description) : "",
      modes: info?.modes ?? [settings.mode],
      source,
    };
  });
}

export { MODE_LABELS, formatDifficulty };
