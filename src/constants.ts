import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import type { GpuBackend, Mode } from "./types";

export const PLUGIN_ID = "opencode.mapperatorinator";
export const PACKAGE_NAME = "opencode-mapperatorinator";
export const SKILL_ID = "osu-map-generator";
export const PLUGIN_VERSION = "0.1.0";

export const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export interface TorchBackendManifest {
  indexUrl: string;
  /** Local version suffix of the PyTorch wheels, e.g. cu130, rocm7.0 or cpu. */
  localVersion: string;
}

export interface RuntimeManifest {
  schemaVersion: number;
  mapperatorinator: {
    repo: string;
    commit: string;
    archiveUrl: string;
    model: string;
    modelVersion: string;
  };
  python: { mapperatorinator: string; ytdlp: string };
  torch: {
    version: string;
    torchaudioVersion: string;
    backends: Record<GpuBackend, TorchBackendManifest>;
  };
  uv: { version: string; assets: Record<string, { url: string; sha256: string; archive: string }> };
  deno: { version: string; assets: Record<string, { url: string; sha256: string }> };
  ytdlp: { spec: string };
}

export const BUNDLED_MANIFEST_PATH = path.join(PACKAGE_ROOT, "runtime", "manifest.json");
export const BUNDLED_DESCRIPTORS_PATH = path.join(PACKAGE_ROOT, "runtime", "descriptors.json");
export const BUNDLED_SKILL_PATH = path.join(PACKAGE_ROOT, "skill", SKILL_ID, "SKILL.md");
export const BUNDLED_PYTHON_DIR = path.join(PACKAGE_ROOT, "runtime", "python");

export function loadManifest(): RuntimeManifest {
  return JSON.parse(readFileSync(BUNDLED_MANIFEST_PATH, "utf8")) as RuntimeManifest;
}

export const DEFAULT_LIMITS = {
  maxDurationMinutes: 15,
  maxDownloadBytes: 12 * 1024 * 1024,
  minFreeDiskGb: 8,
  minFreeDiskGbRocm: 16,
  generationProgressThrottleMs: 1200,
  starRatingMismatchWarning: 0.5,
};

export const LOCAL_AUDIO_EXTENSIONS = new Set([".mp3", ".wav", ".ogg", ".m4a", ".flac"]);
export const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg"]);

export const BUILTIN_CREATOR = "Mapperatorinator";
export const BUILTIN_CFG_SCALE = 1.0;
export const AUTO_STYLE_CFG_SCALE = 1.5;
export const DEFAULT_YEAR = 2023;
export const MIN_YEAR = 2007;
export const MAX_YEAR = 2024;
export const MIN_TARGET_DIFFICULTY = 0.1;
export const MAX_TARGET_DIFFICULTY = 12;

export const SUPPORTED_PLATFORMS: Record<string, string> = {
  win32: "win32-x64",
  linux: "linux-x64",
};

export function platformKey(): string {
  if (process.platform !== "win32" && process.platform !== "linux") {
    throw new Error(`Unsupported platform: ${process.platform}. This plugin supports Windows and Linux.`);
  }
  if (process.arch !== "x64") {
    throw new Error(`Unsupported CPU architecture: ${process.arch}. Only x64 is supported.`);
  }
  return `${process.platform}-${process.arch}`;
}

export const YOUTUBE_HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
  "youtu.be",
  "www.youtu.be",
  "youtube-nocookie.com",
  "www.youtube-nocookie.com",
]);

export function isMode(value: unknown): value is Mode {
  return value === "osu" || value === "taiko" || value === "catch" || value === "mania";
}

export function assetExists(p: string): boolean {
  return existsSync(p);
}
