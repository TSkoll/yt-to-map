import path from "node:path";
import { DEFAULT_LIMITS } from "../constants";
import type { GpuBackendPreference, PluginConfig } from "../types";
import { defaultDataDir, expandHome, findExecutable, findFfmpegPair, resolveFrom } from "../util/paths";
import { isGpuBackendPreference } from "./backend";
import { validateDefaults } from "./validation";

const KNOWN_OPTIONS = new Set([
  "dataDir",
  "cookiesFile",
  "ffmpegPath",
  "ffprobePath",
  "gpuBackend",
  "maxDurationMinutes",
  "defaults",
]);

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/**
 * Parse options from OpenCode's object-form plugin entry. Creative defaults live in options.defaults;
 * everything else here controls installation/runtime integration.
 */
export function loadPluginConfig(rawOptions: Record<string, unknown> | undefined, locationDir: string): PluginConfig {
  const options = rawOptions ?? {};
  const optionIssues: string[] = [];

  for (const key of Object.keys(options)) {
    if (!KNOWN_OPTIONS.has(key)) {
      optionIssues.push(`Unknown plugin option "${key}" was ignored.`);
    }
  }

  const dataDirOption = optionalString(options.dataDir);
  if (options.dataDir !== undefined && !dataDirOption) {
    optionIssues.push("Plugin option dataDir must be a non-empty string; using the default data directory.");
  }
  const dataDir = dataDirOption
    ? resolveFrom(locationDir, dataDirOption)
    : defaultDataDir();

  let cookiesFile: string | undefined;
  if (options.cookiesFile !== undefined) {
    const raw = optionalString(options.cookiesFile);
    if (!raw) optionIssues.push("Plugin option cookiesFile must be a non-empty path; ignoring it.");
    else cookiesFile = resolveFrom(locationDir, raw);
  }

  let ffmpegPath: string | undefined;
  let ffprobePath: string | undefined;
  let ffmpegConfigError = false;
  if (options.ffmpegPath !== undefined) {
    const raw = optionalString(options.ffmpegPath);
    if (!raw) {
      optionIssues.push("Plugin option ffmpegPath must be a non-empty path; looking up ffmpeg on PATH instead.");
    } else {
      const found = findExecutable(raw) ?? findExecutable(resolveFrom(locationDir, raw));
      if (!found) {
        optionIssues.push(`Plugin option ffmpegPath does not point to an executable: ${raw}`);
        ffmpegConfigError = true;
      } else ffmpegPath = found;
    }
  }
  if (options.ffprobePath !== undefined) {
    const raw = optionalString(options.ffprobePath);
    if (!raw) {
      optionIssues.push("Plugin option ffprobePath must be a non-empty path; looking up ffprobe on PATH instead.");
    } else {
      const found = findExecutable(raw) ?? findExecutable(resolveFrom(locationDir, raw));
      if (!found) {
        optionIssues.push(`Plugin option ffprobePath does not point to an executable: ${raw}`);
        ffmpegConfigError = true;
      } else ffprobePath = found;
    }
  }
  if (!ffmpegConfigError) {
    const pair = findFfmpegPair(ffmpegPath, ffprobePath);
    ffmpegPath = pair.ffmpeg;
    ffprobePath = pair.ffprobe;
  }

  let gpuBackend: GpuBackendPreference = "auto";
  if (options.gpuBackend !== undefined) {
    if (isGpuBackendPreference(options.gpuBackend)) {
      gpuBackend = options.gpuBackend;
    } else {
      optionIssues.push('Plugin option gpuBackend must be one of "auto", "cuda", "rocm" or "cpu"; using auto.');
    }
  }

  let maxDurationMinutes = DEFAULT_LIMITS.maxDurationMinutes;
  if (options.maxDurationMinutes !== undefined) {
    const value = options.maxDurationMinutes;
    if (typeof value !== "number" || !Number.isFinite(value) || value < 1 || value > 120) {
      optionIssues.push("Plugin option maxDurationMinutes must be a number between 1 and 120; using 15.");
    } else {
      maxDurationMinutes = value;
    }
  }

  const installDefaultsErrors: string[] = [];
  let installDefaults = {};
  if (options.defaults !== undefined) {
    const result = validateDefaults(options.defaults, "plugin option defaults");
    installDefaults = result.value;
    installDefaultsErrors.push(...result.errors);
  }

  return {
    dataDir,
    cookiesFile,
    ffmpegPath,
    ffprobePath,
    gpuBackend,
    maxDurationMinutes,
    installDefaults,
    installDefaultsErrors,
    optionIssues,
  };
}

export function describeConfigPaths(config: PluginConfig) {
  return {
    dataDir: config.dataDir,
    cookiesFile: config.cookiesFile,
    ffmpegPath: config.ffmpegPath,
    ffprobePath: config.ffprobePath,
    gpuBackend: config.gpuBackend,
  };
}

export function normalizePathForDisplay(p: string): string {
  return path.normalize(p);
}

export { expandHome };
