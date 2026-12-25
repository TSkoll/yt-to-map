import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  DEFAULT_LIMITS,
  IMAGE_EXTENSIONS,
  LOCAL_AUDIO_EXTENSIONS,
  MAX_YEAR,
  MIN_YEAR,
  YOUTUBE_HOSTS,
} from "../constants";
import type { PluginConfig, ResolvedSource, SongMetadata } from "../types";
import { ensureDir, sanitizePathComponent } from "../util/fs";
import type { RuntimeLayout } from "../util/paths";
import { expandHome, resolveFrom } from "../util/paths";
import { runCommand, runCommandSync } from "../util/process";
import { ProgressReporter, type ProgressFn } from "../util/progress";
import type { EnvironmentCheck } from "./runtime";

export class SourceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SourceError";
  }
}

export type ClassifiedSource =
  | { kind: "youtube"; url: string }
  | { kind: "local"; filePath: string };

export function classifySource(sourceInput: string, locationDir: string): ClassifiedSource {
  const source = sourceInput.trim();
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(source)) {
    let parsed: URL;
    try {
      parsed = new URL(source);
    } catch {
      throw new SourceError(`Invalid URL: ${source}`);
    }
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      throw new SourceError("Only http(s) YouTube URLs and local audio files are supported.");
    }
    if (parsed.username || parsed.password) {
      throw new SourceError("URLs with embedded credentials are not supported.");
    }
    const host = parsed.hostname.toLowerCase();
    if (!YOUTUBE_HOSTS.has(host)) {
      throw new SourceError(
        `Unsupported URL host "${parsed.hostname}". This plugin accepts single YouTube video URLs or local audio files.`,
      );
    }
    const pathname = parsed.pathname.replace(/\/+$/, "") || "/";
    const lower = pathname.toLowerCase();
    let singleVideo = false;
    if (host === "youtu.be" || host === "www.youtu.be") {
      singleVideo = /^\/[A-Za-z0-9_-]{6,}$/.test(pathname);
    } else if (lower === "/watch") {
      singleVideo = Boolean(parsed.searchParams.get("v"));
    } else {
      singleVideo = /^\/(?:shorts|live|embed|v)\/[A-Za-z0-9_-]{6,}/.test(pathname);
    }
    if (!singleVideo) {
      throw new SourceError(
        "Only single YouTube video URLs are supported (for example https://www.youtube.com/watch?v=...). " +
          "Playlists, channels, search results and Shorts/stream listings are not accepted.",
      );
    }
    return { kind: "youtube", url: parsed.toString() };
  }

  const filePath = path.resolve(locationDir, expandHome(source));
  return { kind: "local", filePath };
}

export function cleanUploader(uploader: string | undefined): string | undefined {
  if (!uploader) return undefined;
  let name = uploader.trim();
  if (!name) return undefined;
  name = name.replace(/\s*-\s*Topic\s*$/i, "").trim();
  if (/VEVO$/i.test(name) && name.length > 4) name = name.slice(0, -4).trim();
  return name || undefined;
}

const DECORATION_KEYWORDS =
  /\b(official|music|lyric|lyrics|audio|video|visuali[sz]er|m\/?v|mv|hd|4k|1080p|720p|full|clip|explicit|clean|remaster(?:ed)?)\b/i;

export function cleanTitleDecoration(input: string): string {
  let text = input.trim();
  // Drop trailing "| Official Video"-style segments.
  const pipes = text.split(/\s+\|\s+/);
  if (pipes.length > 1) {
    const kept = pipes.filter((part) => !DECORATION_KEYWORDS.test(part));
    text = (kept.length ? kept : [pipes[0]]).join(" | ");
  }
  // Remove bracketed decoration groups, keeping groups like (feat. X) or (Remix).
  let previous = "";
  while (previous !== text) {
    previous = text;
    text = text.replace(/\s*[([{]([^()[\]{}]*)[)\]}]/g, (whole, inner: string) =>
      DECORATION_KEYWORDS.test(inner) ? "" : whole,
    );
  }
  // Remove common unbracketed suffixes after a separator.
  text = text.replace(
    /\s*[-–—]?\s*(?:official\s+)?(?:music\s+)?(?:video|audio|lyric\s+video|lyrics?|visuali[sz]er|m\/?v|mv)\s*$/i,
    "",
  );
  return text.replace(/\s+/g, " ").replace(/[\s\-–—|]+$/g, "").trim();
}

export function splitArtistTitle(rawTitle: string): { artist: string; title: string } | undefined {
  const match = /\s+[-–—]\s+/.exec(rawTitle);
  if (!match) return undefined;
  const artist = rawTitle.slice(0, match.index).trim();
  const title = rawTitle.slice(match.index + match[0].length).trim();
  if (!artist || !title) return undefined;
  return { artist, title };
}

export interface YtMetadata {
  _type?: string;
  id?: string;
  title?: string;
  track?: string;
  artist?: string;
  creator?: string;
  uploader?: string;
  channel?: string;
  release_year?: number;
  upload_date?: string;
  duration?: number;
  is_live?: boolean;
  live_status?: string;
  thumbnail?: string;
  thumbnails?: Array<{ url?: string; width?: number; height?: number }>;
  webpage_url?: string;
}

function str(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

export function deriveYearHint(info: Pick<YtMetadata, "release_year" | "upload_date">): number | undefined {
  if (typeof info.release_year === "number" && info.release_year >= MIN_YEAR && info.release_year <= MAX_YEAR) {
    return Math.trunc(info.release_year);
  }
  if (typeof info.upload_date === "string" && /^\d{8}$/.test(info.upload_date)) {
    const year = Number(info.upload_date.slice(0, 4));
    if (year >= MIN_YEAR && year <= MAX_YEAR) return year;
  }
  return undefined;
}

export function deriveSongMetadata(info: YtMetadata): SongMetadata {
  const rawTitle = str(info.track) || str(info.title) || "Unknown Title";
  const rawArtist = str(info.artist) || str(info.creator);
  let artist: string;
  let title: string;

  if (rawArtist) {
    artist = cleanTitleDecoration(rawArtist) || rawArtist;
    title = cleanTitleDecoration(rawTitle) || rawTitle;
  } else {
    const split = splitArtistTitle(rawTitle);
    if (split) {
      artist = cleanTitleDecoration(split.artist) || split.artist;
      title = cleanTitleDecoration(split.title) || split.title;
    } else {
      artist = cleanUploader(str(info.uploader) || str(info.channel)) || "Unknown Artist";
      title = cleanTitleDecoration(rawTitle) || rawTitle;
    }
  }

  return {
    title: title || rawTitle,
    artist: artist || "Unknown Artist",
    sourceTitle: str(info.title),
    sourceArtist: rawArtist || str(info.uploader) || str(info.channel),
    uploader: str(info.uploader) || str(info.channel),
    sourceUrl: str(info.webpage_url),
    videoId: str(info.id),
    durationSeconds: typeof info.duration === "number" && Number.isFinite(info.duration) ? info.duration : undefined,
    yearHint: deriveYearHint(info),
  };
}

export function deriveLocalMetadata(filePath: string): SongMetadata {
  const base = path.basename(filePath, path.extname(filePath)).trim() || "Unknown Title";
  const split = splitArtistTitle(base);
  if (split) {
    return { title: split.title, artist: split.artist };
  }
  return { title: base, artist: "Unknown Artist" };
}

export function ffprobeDuration(ffprobePath: string, filePath: string): number | undefined {
  const result = runCommandSync(
    ffprobePath,
    ["-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", filePath],
    20000,
  );
  if (!result.ok) return undefined;
  const line = result.stdout.split(/\r?\n/).map((l) => l.trim()).find(Boolean);
  const duration = line ? Number(line) : NaN;
  return Number.isFinite(duration) && duration > 0 ? duration : undefined;
}

const BOT_CHECK_PATTERNS = [
  /sign in to confirm/i,
  /not a bot/i,
  /confirm your age/i,
  /cookies/i,
  /login required/i,
  /failed to decrypt/i,
  /n challenge/i,
  /po token/i,
];

function conciseYtDlpError(stderr: string, stdout: string, logPath: string, config: PluginConfig): string {
  const combined = `${stderr}\n${stdout}`;
  const lines = combined
    .split(/\r?\n/)
    .map((line) => line.replace(/^ERROR:\s*/i, "").trim())
    .filter(Boolean);
  const errorLine =
    lines.find((line) => /ERROR|Sign in to confirm|not a bot|Unsupported URL|Video unavailable|Private video|members-only/i.test(line)) ??
    lines[lines.length - 1] ??
    "yt-dlp failed without an error message";
  let message = errorLine;

  if (BOT_CHECK_PATTERNS.some((pattern) => pattern.test(combined))) {
    message +=
      ` YouTube asked for verification or refused anonymous access. Try updating yt-dlp (call osu_setup with updateYtDlp: true)` +
      (config.cookiesFile
        ? `, or refresh the cookies file configured in plugin option cookiesFile (${config.cookiesFile}).`
        : `, or configure plugin option cookiesFile with a Netscape-format cookies.txt exported from a signed-in browser.`);
  } else if (/unsupported url|incomplete youtube id|invalid url/i.test(combined)) {
    message += " Check that the URL is a single public YouTube video.";
  } else if (/video unavailable|private video|members-only|age-restricted/i.test(combined)) {
    message += " The video may be unavailable, private, region-locked or age-restricted without cookies.";
  } else if (/ffmpeg|ffprobe/i.test(combined)) {
    message += " Check that ffmpeg and ffprobe are installed and working.";
  }
  return `${message}${logPath ? ` (Details: ${logPath})` : ""}`;
}

function ytdlpCommonArgs(denoPath: string, config: PluginConfig): string[] {
  const args = ["--ignore-config", "--no-playlist", "--js-runtimes", `deno:${denoPath}`];
  if (config.cookiesFile) args.push("--cookies", config.cookiesFile);
  return args;
}

function extractJsonObject(stdout: string): unknown {
  const trimmed = stdout.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start >= 0 && end > start) {
      return JSON.parse(trimmed.slice(start, end + 1));
    }
    throw new Error("no JSON object found in yt-dlp output");
  }
}

async function fetchYoutubeInfo(
  url: string,
  layout: RuntimeLayout,
  config: PluginConfig,
  jobDir: string,
  progress: ProgressReporter,
  signal?: AbortSignal,
): Promise<YtMetadata> {
  await progress.update("Fetching YouTube metadata", {}, true);
  const logPath = path.join(jobDir, "metadata.log");
  const args = [
    ...ytdlpCommonArgs(layout.denoPath, config),
    "--no-warnings",
    "--skip-download",
    "--dump-single-json",
    url,
  ];
  const result = await runCommand({
    command: layout.ytdlpPath,
    args,
    env: { ...process.env, PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8" },
    signal,
    logFile: logPath,
    timeoutMs: 180000,
    maxCaptureBytes: 24 * 1024 * 1024,
  });
  if (result.cancelled) throw new SourceError("Cancelled while fetching YouTube metadata.");
  if (result.code !== 0 || result.spawnError) {
    throw new SourceError(
      `Could not fetch YouTube video metadata: ${conciseYtDlpError(result.stderr, result.stdout, logPath, config)}`,
    );
  }
  let info: YtMetadata;
  try {
    info = extractJsonObject(result.stdout) as YtMetadata;
  } catch (error) {
    throw new SourceError(
      `yt-dlp returned metadata that could not be parsed (${error instanceof Error ? error.message : String(error)}). See ${logPath}.`,
    );
  }
  if (info._type === "playlist") {
    throw new SourceError("That URL resolved to a playlist. Only a single YouTube video is supported.");
  }
  if (info.is_live === true || info.live_status === "is_live" || info.live_status === "is_upcoming") {
    throw new SourceError("Live streams and upcoming premieres are not supported. Wait until the video is a finished upload.");
  }
  if (!str(info.title) && !str(info.track)) {
    throw new SourceError("yt-dlp returned no video title; the URL may not point to a playable video.");
  }
  return info;
}

async function downloadYoutubeAudio(
  url: string,
  layout: RuntimeLayout,
  config: PluginConfig,
  envCheck: EnvironmentCheck,
  jobDir: string,
  progress: ProgressReporter,
  signal?: AbortSignal,
): Promise<string> {
  const inputDir = ensureDir(path.join(jobDir, "input"));
  const target = path.join(inputDir, "audio.%(ext)s");
  const logPath = path.join(jobDir, "download.log");
  const ffmpegDir = envCheck.ffmpeg ? path.dirname(envCheck.ffmpeg) : undefined;
  const args = [
    ...ytdlpCommonArgs(layout.denoPath, config),
    "--newline",
    "-f",
    "bestaudio/best",
    "-x",
    "--audio-format",
    "mp3",
    "--audio-quality",
    "0",
    "-o",
    target,
  ];
  if (ffmpegDir) args.push("--ffmpeg-location", ffmpegDir);
  args.push(url);

  await progress.update("Downloading audio from YouTube", {}, true);
  let lastPct = -1;
  let lastUpdate = 0;
  const result = await runCommand({
    command: layout.ytdlpPath,
    args,
    env: { ...process.env, PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8" },
    signal,
    logFile: logPath,
    timeoutMs: 20 * 60 * 1000,
    onLine: (line) => {
      const pctMatch = /\[download\]\s+(\d+(?:\.\d+)?)%/.exec(line);
      if (pctMatch) {
        const pct = Math.floor(Number(pctMatch[1]));
        const now = Date.now();
        if (pct !== lastPct && (now - lastUpdate > 1200 || pct === 100)) {
          lastPct = pct;
          lastUpdate = now;
          void progress.update(`Downloading audio from YouTube ${pct}%`, { percent: pct });
        }
      } else if (/\[ExtractAudio\]/.test(line)) {
        void progress.update("Converting YouTube audio to MP3", {}, true);
      }
    },
  });
  if (result.cancelled) throw new SourceError("Cancelled while downloading YouTube audio.");
  if (result.code !== 0 || result.spawnError) {
    throw new SourceError(`Could not download YouTube audio: ${conciseYtDlpError(result.stderr, result.stdout, logPath, config)}`);
  }
  const audioPath = path.join(inputDir, "audio.mp3");
  if (!existsSync(audioPath) || statSync(audioPath).size < 1024) {
    throw new SourceError(`yt-dlp finished but did not produce audio.mp3. See ${logPath}.`);
  }
  return audioPath;
}

function pickThumbnailUrl(info: YtMetadata): string | undefined {
  const candidates = (info.thumbnails ?? [])
    .filter((t) => typeof t.url === "string" && /^https?:\/\//i.test(t.url))
    .map((t) => ({ url: t.url as string, width: typeof t.width === "number" ? t.width : 0 }));
  const fallback = str(info.thumbnail);
  if (fallback && /^https?:\/\//i.test(fallback)) candidates.push({ url: fallback, width: 0 });
  if (!candidates.length) return undefined;
  const underCap = candidates.filter((c) => c.width > 0 && c.width <= 1920).sort((a, b) => b.width - a.width);
  if (underCap.length) return underCap[0].url;
  return candidates.sort((a, b) => b.width - a.width)[0].url;
}

async function downloadThumbnail(
  info: YtMetadata,
  ffmpegPath: string,
  jobDir: string,
  progress: ProgressReporter,
  signal?: AbortSignal,
): Promise<{ path?: string; warning?: string }> {
  const url = pickThumbnailUrl(info);
  if (!url) return { warning: "No thumbnail was available; generating without a background image." };
  const inputDir = ensureDir(path.join(jobDir, "input"));
  const srcPath = path.join(inputDir, "thumbnail.download");
  const outPath = path.join(inputDir, "thumbnail.jpg");
  try {
    await progress.update("Downloading thumbnail", {}, true);
    const response = await fetch(url, {
      redirect: "follow",
      headers: { "User-Agent": "Mozilla/5.0 (compatible; opencode-mapperatorinator/0.1.0)" },
      signal,
    });
    if (!response.ok) return { warning: `Thumbnail download failed (HTTP ${response.status}); generating without a background image.` };
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length === 0 || buffer.length > DEFAULT_LIMITS.maxDownloadBytes) {
      return { warning: "Thumbnail was empty or too large; generating without a background image." };
    }
    writeFileSync(srcPath, buffer);
    const ffmpeg = await runCommand({
      command: ffmpegPath,
      args: ["-y", "-hide_banner", "-loglevel", "error", "-i", srcPath, "-vf", "scale='min(1920,iw)':-2", "-q:v", "2", outPath],
      signal,
      logFile: path.join(jobDir, "thumbnail.log"),
      timeoutMs: 45000,
    });
    if (ffmpeg.cancelled) return { warning: "Cancelled while converting the thumbnail." };
    if (ffmpeg.code !== 0 || !existsSync(outPath) || statSync(outPath).size === 0) {
      return { warning: "Thumbnail could not be converted to JPEG; generating without a background image." };
    }
    return { path: outPath };
  } catch (error) {
    if (signal?.aborted) throw new SourceError("Cancelled while downloading the thumbnail.");
    return { warning: `Thumbnail could not be downloaded (${error instanceof Error ? error.message : String(error)}); generating without a background image.` };
  }
}

function verifyAudioDuration(
  audioPath: string,
  ffprobePath: string,
  maxDurationMinutes: number,
  declaredDuration?: number,
): { durationSeconds?: number; warning?: string } {
  const probed = ffprobeDuration(ffprobePath, audioPath);
  const duration = probed ?? declaredDuration;
  if (duration === undefined) {
    return { warning: "Could not determine audio duration with ffprobe; continuing because the file exists." };
  }
  if (duration < 2) {
    throw new SourceError(`Audio is too short to map (${duration.toFixed(1)} seconds).`);
  }
  const maxSeconds = maxDurationMinutes * 60;
  if (duration > maxSeconds) {
    throw new SourceError(
      `Audio is ${(duration / 60).toFixed(1)} minutes long, exceeding the configured limit of ${maxDurationMinutes} minutes. ` +
        `Raise plugin option maxDurationMinutes, or provide a shorter audio file.`,
    );
  }
  return { durationSeconds: duration };
}

export interface ResolveSourceOptions {
  source: string;
  config: PluginConfig;
  layout: RuntimeLayout;
  envCheck: EnvironmentCheck;
  locationDir: string;
  jobDir: string;
  includeThumbnail: boolean;
  backgroundImage?: string;
  progress?: ProgressFn;
  signal?: AbortSignal;
}

export async function resolveSource(options: ResolveSourceOptions): Promise<ResolvedSource> {
  const { config, layout, envCheck, locationDir, jobDir, progress: progressFn, signal } = options;
  const progress = new ProgressReporter(progressFn, 900);
  const classified = classifySource(options.source, locationDir);
  const warnings: string[] = [];
  let backgroundPath: string | undefined;

  if (options.backgroundImage) {
    const bg = resolveFrom(locationDir, options.backgroundImage);
    if (!existsSync(bg) || !statSync(bg).isFile()) {
      throw new SourceError(`Custom background image not found: ${bg}`);
    }
    if (!IMAGE_EXTENSIONS.has(path.extname(bg).toLowerCase())) {
      throw new SourceError("backgroundImage must be a .png, .jpg or .jpeg file.");
    }
    backgroundPath = bg;
  }

  if (classified.kind === "local") {
    const audioPath = classified.filePath;
    if (!existsSync(audioPath) || !statSync(audioPath).isFile()) {
      throw new SourceError(`Local audio file not found: ${audioPath}`);
    }
    const ext = path.extname(audioPath).toLowerCase();
    if (!LOCAL_AUDIO_EXTENSIONS.has(ext)) {
      throw new SourceError(
        `Unsupported audio extension "${ext || "(none)"}". Supported: ${[...LOCAL_AUDIO_EXTENSIONS].join(", ")}.`,
      );
    }
    if (!envCheck.ffprobe) throw new SourceError("ffprobe is not available; cannot inspect the audio file.");
    const duration = verifyAudioDuration(audioPath, envCheck.ffprobe, config.maxDurationMinutes);
    if (duration.warning) warnings.push(duration.warning);
    return {
      kind: "local",
      audioPath,
      backgroundPath,
      metadata: { ...deriveLocalMetadata(audioPath), durationSeconds: duration.durationSeconds },
      warnings,
    };
  }

  if (!envCheck.ffmpeg || !envCheck.ffprobe) {
    throw new SourceError("ffmpeg and ffprobe are required to download and map YouTube audio.");
  }
  const info = await fetchYoutubeInfo(classified.url, layout, config, jobDir, progress, signal);
  if (typeof info.duration === "number" && info.duration > config.maxDurationMinutes * 60) {
    throw new SourceError(
      `Video is ${(info.duration / 60).toFixed(1)} minutes long, exceeding the configured limit of ${config.maxDurationMinutes} minutes. ` +
        `Raise plugin option maxDurationMinutes if you really want to map it.`,
    );
  }

  const audioPath = await downloadYoutubeAudio(classified.url, layout, config, envCheck, jobDir, progress, signal);
  const duration = verifyAudioDuration(audioPath, envCheck.ffprobe, config.maxDurationMinutes, info.duration);
  if (duration.warning) warnings.push(duration.warning);

  if (!backgroundPath && options.includeThumbnail) {
    const thumb = await downloadThumbnail(info, envCheck.ffmpeg, jobDir, progress, signal);
    if (thumb.path) backgroundPath = thumb.path;
    if (thumb.warning) warnings.push(thumb.warning);
  }

  const metadata = deriveSongMetadata(info);
  if (duration.durationSeconds !== undefined) metadata.durationSeconds = duration.durationSeconds;
  metadata.sourceUrl = metadata.sourceUrl || classified.url;
  return {
    kind: "youtube",
    audioPath,
    backgroundPath,
    metadata,
    warnings,
  };
}

/** Create a readable working folder name while keeping paths safe on all platforms. */
export function safeSongFolderStem(artist: string, title: string): string {
  const stem = sanitizePathComponent(`${artist} - ${title}`, "osu-map", 96);
  return stem;
}

export function readJsonSafe<T>(filePath: string): T | undefined {
  try {
    return JSON.parse(readFileSync(filePath, "utf8")) as T;
  } catch {
    return undefined;
  }
}
