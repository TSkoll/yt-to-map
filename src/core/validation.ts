import {
  DEFAULT_SETTING_KEYS,
  GENERATE_ONLY_KEYS,
  MODE_LABELS,
  type DefaultSettings,
  type GenerateRequest,
  type Mode,
  type ProfileDiagnostic,
  type SettingKey,
} from "../types";
import {
  DEFAULT_YEAR,
  MAX_TARGET_DIFFICULTY,
  MAX_YEAR,
  MIN_TARGET_DIFFICULTY,
  MIN_YEAR,
} from "../constants";
import { getDescriptor, normalizeLooseMode, suggestDescriptors } from "./catalog";
import { normalizeTagToken } from "../util/fs";

export interface DefaultsValidation {
  value: DefaultSettings;
  errors: string[];
  warnings: string[];
}

export interface RequestValidation {
  value: GenerateRequest | null;
  errors: string[];
  warnings: string[];
}

const ALLOWED_GENERATE_KEYS = new Set<string>([...DEFAULT_SETTING_KEYS, ...GENERATE_ONLY_KEYS]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function checkNumber(
  key: string,
  value: unknown,
  min: number,
  max: number,
  errors: string[],
  opts: { integer?: boolean } = {},
): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    errors.push(`${key} must be a finite number.`);
    return undefined;
  }
  if (opts.integer && !Number.isInteger(value)) {
    errors.push(`${key} must be an integer.`);
    return undefined;
  }
  if (value < min || value > max) {
    errors.push(`${key} must be between ${min} and ${max} (received ${value}).`);
    return undefined;
  }
  return value;
}

function checkString(key: string, value: unknown, errors: string[], maxLength = 120): string | undefined {
  if (typeof value !== "string") {
    errors.push(`${key} must be a string.`);
    return undefined;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    errors.push(`${key} must not be empty.`);
    return undefined;
  }
  if (trimmed.length > maxLength) {
    errors.push(`${key} must be at most ${maxLength} characters.`);
    return undefined;
  }
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) {
    errors.push(`${key} must not contain control characters.`);
    return undefined;
  }
  return trimmed;
}

function checkBoolean(key: string, value: unknown, errors: string[]): boolean | undefined {
  if (typeof value !== "boolean") {
    errors.push(`${key} must be true or false.`);
    return undefined;
  }
  return value;
}

function checkDescriptorList(
  key: string,
  value: unknown,
  errors: string[],
): string[] | undefined {
  if (!Array.isArray(value)) {
    errors.push(`${key} must be an array of descriptor names.`);
    return undefined;
  }
  if (value.length > 64) {
    errors.push(`${key} may contain at most 64 descriptors.`);
  }
  const out: string[] = [];
  for (const raw of value) {
    if (typeof raw !== "string" || !raw.trim()) {
      errors.push(`${key} entries must be non-empty strings.`);
      continue;
    }
    const info = getDescriptor(raw);
    if (!info) {
      const suggestions = suggestDescriptors(raw);
      errors.push(
        `Unknown descriptor "${raw}" in ${key}.${suggestions.length ? ` Closest valid names: ${suggestions.join(", ")}.` : ""}`,
      );
      continue;
    }
    if (!out.includes(info.name)) out.push(info.name);
  }
  return out;
}

function checkTags(value: unknown, errors: string[]): string[] | undefined {
  if (!Array.isArray(value)) {
    errors.push("tags must be an array of strings.");
    return undefined;
  }
  if (value.length > 32) errors.push("tags may contain at most 32 entries.");
  const out: string[] = [];
  for (const raw of value) {
    if (typeof raw !== "string") {
      errors.push("tags entries must be strings.");
      continue;
    }
    const token = normalizeTagToken(raw);
    if (!token) continue;
    if (!out.includes(token)) out.push(token);
  }
  return out.slice(0, 32);
}

/**
 * Validate and normalize a defaults object (install options, a profile, or the defaults part of a request).
 * Invalid fields are reported and omitted; valid fields are still returned.
 */
export function validateDefaults(raw: unknown, sourceLabel = "defaults"): DefaultsValidation {
  const errors: string[] = [];
  const warnings: string[] = [];
  const value: DefaultSettings = {};

  if (!isPlainObject(raw)) {
    errors.push(`${sourceLabel} must be an object.`);
    return { value, errors, warnings };
  }

  for (const key of Object.keys(raw)) {
    if (!(DEFAULT_SETTING_KEYS as readonly string[]).includes(key)) {
      const hint = key === "stars"
        ? ' Use "difficulty" for the target star rating.'
        : key === "gamemode"
          ? ' Use "mode" (osu, taiko, catch, mania).'
          : key === "avoid"
            ? ' Use "negativeDescriptors".'
            : "";
      errors.push(`Unknown setting "${key}" in ${sourceLabel}.${hint}`);
    }
  }

  const assign = <K extends SettingKey>(key: K, val: DefaultSettings[K] | undefined) => {
    if (val !== undefined) value[key] = val;
  };

  if ("difficulty" in raw) {
    assign(
      "difficulty",
      checkNumber("difficulty", raw.difficulty, MIN_TARGET_DIFFICULTY, MAX_TARGET_DIFFICULTY, errors) as number | undefined,
    );
  }
  if ("mode" in raw) {
    const mode = normalizeLooseMode(raw.mode);
    if (!mode) errors.push("mode must be one of: osu, taiko, catch, mania.");
    else value.mode = mode;
  }
  if ("keycount" in raw) {
    assign("keycount", checkNumber("keycount", raw.keycount, 1, 18, errors, { integer: true }) as number | undefined);
  }
  if ("year" in raw) {
    assign("year", checkNumber("year", raw.year, MIN_YEAR, MAX_YEAR, errors, { integer: true }) as number | undefined);
  }
  if ("mapperId" in raw) {
    assign("mapperId", checkNumber("mapperId", raw.mapperId, 1, 2_147_483_647, errors, { integer: true }) as number | undefined);
  }
  if ("hitsounded" in raw) assign("hitsounded", checkBoolean("hitsounded", raw.hitsounded, errors));
  if ("superTiming" in raw) assign("superTiming", checkBoolean("superTiming", raw.superTiming, errors));
  if ("thumbnail" in raw) assign("thumbnail", checkBoolean("thumbnail", raw.thumbnail, errors));
  if ("seed" in raw) {
    assign("seed", checkNumber("seed", raw.seed, 0, 2_147_483_647, errors, { integer: true }) as number | undefined);
  }
  if ("creator" in raw) assign("creator", checkString("creator", raw.creator, errors, 100));
  if ("version" in raw) assign("version", checkString("version", raw.version, errors, 120));
  if ("outputDir" in raw) assign("outputDir", checkString("outputDir", raw.outputDir, errors, 500));
  if ("descriptors" in raw) {
    const list = checkDescriptorList("descriptors", raw.descriptors, errors);
    if (list && list.length) assign("descriptors", list);
  }
  if ("negativeDescriptors" in raw) {
    const list = checkDescriptorList("negativeDescriptors", raw.negativeDescriptors, errors);
    if (list && list.length) assign("negativeDescriptors", list);
  }
  if ("tags" in raw) {
    const list = checkTags(raw.tags, errors);
    if (list && list.length) assign("tags", list);
  }
  if ("cfgScale" in raw) {
    assign("cfgScale", checkNumber("cfgScale", raw.cfgScale, 0, 10, errors) as number | undefined);
  }
  if ("circleSize" in raw) {
    assign("circleSize", checkNumber("circleSize", raw.circleSize, 0, 10, errors) as number | undefined);
  }
  if ("sliderMultiplier" in raw) {
    assign("sliderMultiplier", checkNumber("sliderMultiplier", raw.sliderMultiplier, 0.1, 10, errors) as number | undefined);
  }
  if ("hpDrainRate" in raw) {
    assign("hpDrainRate", checkNumber("hpDrainRate", raw.hpDrainRate, 0, 10, errors) as number | undefined);
  }
  if ("overallDifficulty" in raw) {
    assign("overallDifficulty", checkNumber("overallDifficulty", raw.overallDifficulty, 0, 10, errors) as number | undefined);
  }
  if ("approachRate" in raw) {
    assign("approachRate", checkNumber("approachRate", raw.approachRate, 0, 10, errors) as number | undefined);
  }
  if ("sliderTickRate" in raw) {
    assign("sliderTickRate", checkNumber("sliderTickRate", raw.sliderTickRate, 0.5, 8, errors) as number | undefined);
  }
  if ("holdNoteRatio" in raw) {
    assign("holdNoteRatio", checkNumber("holdNoteRatio", raw.holdNoteRatio, 0, 1, errors) as number | undefined);
  }
  if ("scrollSpeedRatio" in raw) {
    assign("scrollSpeedRatio", checkNumber("scrollSpeedRatio", raw.scrollSpeedRatio, 0, 1, errors) as number | undefined);
  }
  if ("temperature" in raw) {
    assign("temperature", checkNumber("temperature", raw.temperature, 0, 2, errors) as number | undefined);
  }
  if ("topP" in raw) {
    assign("topP", checkNumber("topP", raw.topP, 0, 1, errors) as number | undefined);
  }

  return { value, errors, warnings };
}

/** Validate/normalize a full generation request (tools will wrap further validation in the core). */
export function validateGenerateRequest(raw: unknown): RequestValidation {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!isPlainObject(raw)) {
    return { value: null, errors: ["Generation input must be an object."], warnings };
  }
  for (const key of Object.keys(raw)) {
    if (!ALLOWED_GENERATE_KEYS.has(key)) {
      errors.push(`Unknown generation argument "${key}".`);
    }
  }

  const defaultsRaw: Record<string, unknown> = {};
  for (const key of DEFAULT_SETTING_KEYS) {
    if (key in raw) defaultsRaw[key] = raw[key];
  }
  const defaultsResult = validateDefaults(defaultsRaw, "generation arguments");
  errors.push(...defaultsResult.errors);
  warnings.push(...defaultsResult.warnings);

  if (typeof raw.source !== "string" || !raw.source.trim()) {
    errors.push("source must be a YouTube URL or a local audio file path.");
  }

  const value: GenerateRequest = {
    ...defaultsResult.value,
    source: typeof raw.source === "string" ? raw.source.trim() : "",
  };

  // An explicit empty list clears inherited style/tags defaults and must not be confused with "not provided".
  for (const listKey of ["descriptors", "negativeDescriptors", "tags"] as const) {
    if (Array.isArray(raw[listKey]) && raw[listKey].length === 0) {
      (value as unknown as Record<string, unknown>)[listKey] = [];
    }
  }

  const assignString = (key: "title" | "artist" | "style" | "backgroundImage" | "profile", maxLength: number) => {
    if (!(key in raw) || raw[key] === undefined) return;
    const checked = checkString(key, raw[key], errors, maxLength);
    if (checked !== undefined) value[key] = checked;
  };
  assignString("title", 200);
  assignString("artist", 200);
  assignString("backgroundImage", 500);
  assignString("style", 2000);
  if ("profile" in raw && raw.profile !== undefined) {
    const checked = checkString("profile", raw.profile, errors, 40);
    if (checked !== undefined) {
      if (checked.toLowerCase() === "none") value.profile = "none";
      else {
        const normalized = normalizeProfileName(checked);
        if (!normalized) errors.push("profile must be 'none' or a profile name using lowercase letters, digits, '_' or '-' (max 32 chars).");
        else value.profile = normalized;
      }
    }
  }

  let startTime: number | undefined;
  let endTime: number | undefined;
  if ("startTime" in raw && raw.startTime !== undefined) {
    startTime = checkNumber("startTime", raw.startTime, 0, 24 * 60 * 60 * 1000, errors, { integer: true }) as number | undefined;
  }
  if ("endTime" in raw && raw.endTime !== undefined) {
    endTime = checkNumber("endTime", raw.endTime, 0, 24 * 60 * 60 * 1000, errors, { integer: true }) as number | undefined;
  }
  if (startTime !== undefined && endTime !== undefined && endTime <= startTime) {
    errors.push("endTime must be greater than startTime (both are in milliseconds).");
  } else {
    if (startTime !== undefined) value.startTime = startTime;
    if (endTime !== undefined) value.endTime = endTime;
  }

  if ("previewTime" in raw && raw.previewTime !== undefined) {
    const preview = checkNumber("previewTime", raw.previewTime, 0, 24 * 60 * 60 * 1000, errors, { integer: true });
    if (preview !== undefined) value.previewTime = preview;
  }

  return { value, errors, warnings };
}

export function normalizeProfileName(input: string): string | null {
  const name = input.trim().toLowerCase();
  return /^[a-z0-9][a-z0-9_-]{0,31}$/.test(name) ? name : null;
}

export interface PreferencesValidation {
  version: 1;
  activeProfile: string | null;
  profiles: Record<string, DefaultSettings>;
  diagnostics: ProfileDiagnostic[];
}

/** Validate preferences.json, keeping valid fields and reporting invalid ones. */
export function validatePreferencesData(raw: unknown): PreferencesValidation {
  const diagnostics: ProfileDiagnostic[] = [];
  const profiles: Record<string, DefaultSettings> = {};
  let activeProfile: string | null = null;

  if (!isPlainObject(raw)) {
    diagnostics.push({ message: "Preferences file must contain a JSON object." });
    return { version: 1, activeProfile, profiles, diagnostics };
  }
  if (raw.version !== 1) {
    diagnostics.push({ field: "version", message: `Unsupported preferences version: ${String(raw.version)} (expected 1).` });
  }
  if (raw.activeProfile !== null && raw.activeProfile !== undefined) {
    if (typeof raw.activeProfile !== "string") {
      diagnostics.push({ field: "activeProfile", message: "activeProfile must be a string or null." });
    } else {
      const name = normalizeProfileName(raw.activeProfile);
      if (!name) diagnostics.push({ field: "activeProfile", message: `Invalid active profile name "${raw.activeProfile}".` });
      else activeProfile = name;
    }
  }
  if (!isPlainObject(raw.profiles)) {
    diagnostics.push({ field: "profiles", message: "profiles must be an object keyed by profile name." });
    return { version: 1, activeProfile, profiles, diagnostics };
  }
  for (const [rawName, rawProfile] of Object.entries(raw.profiles)) {
    const name = normalizeProfileName(rawName);
    if (!name) {
      diagnostics.push({ profile: rawName, message: "Invalid profile name. Use lowercase letters, digits, '_' or '-' (max 32 chars)." });
      continue;
    }
    const result = validateDefaults(rawProfile, `profile "${name}"`);
    profiles[name] = result.value;
    for (const message of result.errors) diagnostics.push({ profile: name, message });
    for (const message of result.warnings) diagnostics.push({ profile: name, message });
  }
  return { version: 1, activeProfile, profiles, diagnostics };
}

export function validateModeCompatibility(
  settings: DefaultSettings,
  mode: Mode,
  source: "request" | "defaults",
): { errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  const isRequest = source === "request";
  const report = (message: string) => {
    if (isRequest) errors.push(message);
    else warnings.push(`Ignored default: ${message}`);
  };

  const modeLabel = MODE_LABELS[mode];

  if (settings.circleSize !== undefined && mode === "mania") {
    report(`circleSize is not used for osu!mania (use keycount instead).`);
  }
  if (settings.keycount !== undefined && mode !== "mania") {
    report(`keycount only applies to osu!mania (mode is ${modeLabel}).`);
  }
  if (settings.holdNoteRatio !== undefined && mode !== "mania") {
    report(`holdNoteRatio only applies to osu!mania (mode is ${modeLabel}).`);
  }
  if (settings.scrollSpeedRatio !== undefined && !(mode === "taiko" || mode === "mania")) {
    report(`scrollSpeedRatio only applies to osu!taiko and osu!mania (mode is ${modeLabel}).`);
  }
  return { errors, warnings };
}

export function defaultYearIfUnknown(yearHint: number | undefined): number {
  if (yearHint && yearHint >= MIN_YEAR && yearHint <= MAX_YEAR) return yearHint;
  return DEFAULT_YEAR;
}
