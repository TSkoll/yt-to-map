import path from "node:path";
import { MODE_IDS, type ResolvedSettings } from "../types";
import { normalizeTagToken } from "../util/fs";
import { formatDifficulty } from "./settings";

export function toHydraPath(filePath: string): string {
  return path.resolve(filePath).replace(/\\/g, "/");
}

/**
 * Quote a string for a Hydra override.
 *
 * Hydra's override lexer keeps backslashes inside quotes and only treats a backslash immediately
 * before the closing delimiter as an escape, so values ending in a backslash are trimmed here.
 * Single quotes are preferred when the value contains double quotes, and vice versa.
 */
export function hydraQuote(value: string): string {
  const safe = value.replace(/\\+$/g, "");
  if (!safe.includes("'")) {
    return `'${safe}'`;
  }
  if (!safe.includes('"')) {
    return `"${safe}"`;
  }
  return `"${safe.replace(/"/g, '\\"')}"`;
}

export function hydraStringList(items: string[]): string {
  const inner = items
    .map((item) => `'${item.replace(/\\+$/g, "").replace(/'/g, "\\'")}'`)
    .join(", ");
  // Hydra expects an unquoted list literal in argv: key=['a', 'b'].
  // Shell users get the same result because the shell strips the outer double quotes from key="['a','b']".
  return `[${inner}]`;
}

function hydraList(items: string[]): string {
  return hydraStringList(items);
}

export function encodeTagPart(value: string): string {
  return value.trim().replace(/\s+/g, "_").replace(/[^A-Za-z0-9/_+.\-]/g, "_");
}

export interface BuildTagsInput {
  settings: ResolvedSettings;
  year: number;
}

export function buildBeatmapTags(input: BuildTagsInput): string {
  const { settings, year } = input;
  const parts: string[] = [
    "ai-generated",
    "mapperatorinator-v32",
    "opencode-mapperatorinator",
    `target=${formatDifficulty(settings.difficulty)}`,
    `mode=${settings.mode}`,
    `seed=${settings.seed}`,
    `year=${year}`,
  ];
  if (settings.mapperId !== undefined) parts.push(`mapper_id=${settings.mapperId}`);
  if (settings.descriptors.length) {
    parts.push(...settings.descriptors.map((name) => `descriptor=${encodeTagPart(name)}`));
  }
  if (settings.negativeDescriptors.length) {
    parts.push(...settings.negativeDescriptors.map((name) => `avoid=${encodeTagPart(name)}`));
  }
  for (const tag of settings.tags) {
    const token = normalizeTagToken(tag);
    if (token && !parts.includes(token)) parts.push(token);
  }
  return parts.join(" ");
}

export interface HydraBuildInput {
  settings: ResolvedSettings;
  audioPath: string;
  outputPath: string;
  title: string;
  artist: string;
  backgroundPath?: string;
  previewTime?: number;
  year: number;
}

export interface HydraBuildResult {
  args: string[];
  tags: string;
  overrides: Record<string, string | number | boolean | string[]>;
}

/**
 * Build Mapperatorinator CLI overrides. The returned args must be passed to spawn as an argv array,
 * never through a shell.
 */
export function buildHydraArgs(input: HydraBuildInput): HydraBuildResult {
  const { settings, year } = input;
  const tags = buildBeatmapTags({ settings, year });
  const entries: Array<[string, string]> = [];
  const overrides: Record<string, string | number | boolean | string[]> = {};

  const addString = (key: string, value: string) => {
    entries.push([key, hydraQuote(value)]);
    overrides[key] = value;
  };
  const addRaw = (key: string, value: string, rawValue: string | number | boolean) => {
    entries.push([key, value]);
    overrides[key] = rawValue;
  };
  const addNumber = (key: string, value: number | undefined) => {
    if (value === undefined) return;
    addRaw(key, String(value), value);
  };
  const addBool = (key: string, value: boolean) => {
    addRaw(key, value ? "true" : "false", value);
  };
  const addList = (key: string, value: string[]) => {
    if (!value.length) return;
    entries.push([key, hydraList(value)]);
    overrides[key] = value;
  };

  addString("audio_path", toHydraPath(input.audioPath));
  addString("output_path", toHydraPath(input.outputPath));
  addNumber("gamemode", MODE_IDS[settings.mode]);
  addNumber("difficulty", settings.difficulty);
  addNumber("year", year);
  addBool("hitsounded", settings.hitsounded);
  addNumber("seed", settings.seed);
  addNumber("mapper_id", settings.mapperId);
  addList("descriptors", settings.descriptors);
  addList("negative_descriptors", settings.negativeDescriptors);
  addNumber("cfg_scale", settings.cfgScale);
  addString("title", input.title);
  addString("artist", input.artist);
  addString("creator", settings.creator);
  addString("version", settings.version);
  addString("tags", tags);

  if (input.backgroundPath) addString("background", toHydraPath(input.backgroundPath));
  if (input.previewTime !== undefined) addNumber("preview_time", input.previewTime);
  addBool("export_osz", true);

  if (settings.mode === "mania") {
    addNumber("keycount", settings.keycount ?? 4);
    addNumber("hold_note_ratio", settings.holdNoteRatio);
  }
  if ((settings.mode === "osu" || settings.mode === "catch") && settings.circleSize !== undefined) {
    addNumber("circle_size", settings.circleSize);
  }
  if (settings.sliderMultiplier !== undefined) addNumber("slider_multiplier", settings.sliderMultiplier);
  addNumber("hp_drain_rate", settings.hpDrainRate);
  addNumber("overall_difficulty", settings.overallDifficulty);
  addNumber("approach_rate", settings.approachRate);
  addNumber("slider_tick_rate", settings.sliderTickRate);
  if (settings.mode === "taiko" || settings.mode === "mania") {
    addNumber("scroll_speed_ratio", settings.scrollSpeedRatio);
  }
  addNumber("temperature", settings.temperature);
  addNumber("top_p", settings.topP);
  addBool("super_timing", settings.superTiming);
  addNumber("start_time", settings.startTime);
  addNumber("end_time", settings.endTime);

  const args = entries.map(([key, value]) => `${key}=${value}`);
  return { args, tags, overrides };
}
