import { randomInt } from "node:crypto";
import path from "node:path";
import {
  AUTO_STYLE_CFG_SCALE,
  BUILTIN_CFG_SCALE,
  BUILTIN_CREATOR,
} from "../constants";
import {
  DEFAULT_SETTING_KEYS,
  MODE_LABELS,
  type DefaultSettings,
  type DescriptorRef,
  type GenerateRequest,
  type Mode,
  type PluginConfig,
  type ResolvedSettings,
  type SettingKey,
  type StyleResolution,
  type ValueSource,
} from "../types";
import { expandHome } from "../util/paths";
import {
  descriptorCapabilityWarning,
  getDescriptor,
  toDescriptorRef,
  validateExplicitDescriptors,
} from "./catalog";
import { checkDescriptorModesForDefaults, type PreferencesSnapshot, resolveRequestedProfileName } from "./preferences";
import { describeStyle, detectDescriptorConflicts, resolveStyleForGeneration } from "./style";

export class SettingsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SettingsError";
  }
}

export interface ResolveSettingsInput {
  request: GenerateRequest;
  config: PluginConfig;
  prefs: PreferencesSnapshot;
  locationDir: string;
}

export interface ResolveSettingsResult {
  settings: ResolvedSettings;
  style?: StyleResolution;
  profileName: string | null;
  warnings: string[];
}

function describeDescriptorList(refs: DescriptorRef[]): string[] {
  return refs.map((ref) => ref.name);
}

export function formatDifficulty(difficulty: number): string {
  return Number.isInteger(difficulty) ? difficulty.toFixed(1) : String(difficulty);
}

export function resolveSettings(input: ResolveSettingsInput): ResolveSettingsResult {
  const { request, config, prefs, locationDir } = input;
  const warnings: string[] = [];

  if (config.installDefaultsErrors.length) {
    throw new SettingsError(
      `Invalid defaults in OpenCode plugin options (options.defaults): ${config.installDefaultsErrors.join(" ")}`,
    );
  }

  const validation = prefs.validation;
  // Problems in the active profile (or the activeProfile field) must not be silently ignored.
  for (const d of validation.diagnostics) {
    const isActiveField = d.field === "activeProfile";
    const isActiveProfile = validation.activeProfile !== null && d.profile === validation.activeProfile;
    if (isActiveField || isActiveProfile) {
      throw new SettingsError(
        `Active preferences profile has validation problems: ${d.message} ` +
          `Fix ${prefs.path} or update your defaults with osu_preferences.`,
      );
    }
    warnings.push(
      `Inactive preferences profile ${d.profile ? `"${d.profile}" ` : ""}has a problem: ${d.message}`,
    );
  }

  if (
    request.profile === undefined &&
    validation.activeProfile &&
    !Object.prototype.hasOwnProperty.call(validation.profiles, validation.activeProfile)
  ) {
    warnings.push(
      `activeProfile "${validation.activeProfile}" does not exist in preferences; saved profile defaults were skipped. ` +
        `Use osu_preferences use <profile> to repair it.`,
    );
  }
  const profileChoice = resolveRequestedProfileName(request.profile, validation);
  if (profileChoice.error) throw new SettingsError(profileChoice.error);
  const profileName = profileChoice.name;
  if (profileName && validation.diagnostics.some((d) => d.profile === profileName)) {
    const details = validation.diagnostics
      .filter((d) => d.profile === profileName)
      .map((d) => d.message)
      .join(" ");
    throw new SettingsError(
      `Selected profile "${profileName}" has validation problems: ${details} Fix ${prefs.path} or update the profile with osu_preferences.`,
    );
  }
  const profile: DefaultSettings | undefined = profileName ? validation.profiles[profileName] : undefined;
  const install = config.installDefaults;

  // Mode is needed before mode-specific style resolution. A term like chordjack can still infer mania.
  const baselineMode: Mode = profile?.mode ?? install.mode ?? "osu";
  let style: StyleResolution | undefined;
  if (request.style !== undefined) {
    const resolvedStyle = resolveStyleForGeneration(request.style, request.mode, baselineMode);
    if (resolvedStyle.errors.length) {
      throw new SettingsError(`Style request could not be applied: ${resolvedStyle.errors.join(" ")}`);
    }
    style = resolvedStyle.resolution;
  }

  let mode: Mode;
  let modeSource: ValueSource;
  if (request.mode !== undefined) {
    mode = request.mode;
    modeSource = "request";
  } else if (style?.modeInferred) {
    mode = style.mode;
    modeSource = "style";
  } else if (profile?.mode !== undefined) {
    mode = profile.mode;
    modeSource = "profile";
  } else if (install.mode !== undefined) {
    mode = install.mode;
    modeSource = "install-defaults";
  } else {
    mode = "osu";
    modeSource = "built-in";
  }
  // If a style was resolved earlier, its mode already incorporates explicit/default mode rules.
  if (style) mode = style.mode;

  const modeLabel = MODE_LABELS[mode];
  const sources: Record<string, ValueSource> = { mode: modeSource };

  const pick = <K extends SettingKey>(
    key: K,
    styleEligible = false,
  ): { value: DefaultSettings[K] | undefined; source: ValueSource | undefined } => {
    const requestValue = request[key];
    if (requestValue !== undefined) return { value: requestValue, source: "request" };
    if (styleEligible && style) {
      const styleValue = (style.suggestedControls as Record<string, unknown>)[key];
      if (styleValue !== undefined) return { value: styleValue as DefaultSettings[K], source: "style" };
    }
    const profileValue = profile?.[key];
    if (profileValue !== undefined) return { value: profileValue, source: "profile" };
    const installValue = install[key];
    if (installValue !== undefined) return { value: installValue, source: "install-defaults" };
    return { value: undefined, source: undefined };
  };

  // ----- Difficulty -----
  const difficultyPick = pick("difficulty");
  if (difficultyPick.value === undefined) {
    const hint = profileName
      ? `Profile "${profileName}" does not define difficulty either.`
      : "No saved profile or install default defines difficulty.";
    throw new SettingsError(
      `Missing target difficulty. Ask for a star rating such as 7★ (difficulty 7.0), or save a default with osu_preferences. ${hint}`,
    );
  }
  const difficulty = difficultyPick.value;
  sources.difficulty = difficultyPick.source ?? "built-in";

  // ----- Scalars -----
  const hitsoundedPick = pick("hitsounded", true);
  const hitsounded = hitsoundedPick.value ?? true;
  sources.hitsounded = hitsoundedPick.source ?? "built-in";

  const superTimingPick = pick("superTiming", true);
  const superTiming = superTimingPick.value ?? false;
  sources.superTiming = superTimingPick.source ?? "built-in";

  const yearPick = pick("year", true);
  let year = yearPick.value;
  if (yearPick.source) sources.year = yearPick.source;

  const mapperIdPick = pick("mapperId");
  const mapperId = mapperIdPick.value;
  if (mapperIdPick.source) sources.mapperId = mapperIdPick.source;

  const creatorPick = pick("creator");
  const creator = creatorPick.value ?? BUILTIN_CREATOR;
  sources.creator = creatorPick.source ?? "built-in";

  const versionPick = pick("version");
  const version = versionPick.value ?? `Mapperatorinator ${formatDifficulty(difficulty)}★`;
  sources.version = versionPick.source ?? "auto";

  const seedPick = pick("seed");
  const seed = seedPick.value ?? randomInt(0, 65536);
  sources.seed = seedPick.source ?? "auto";

  const thumbnailPick = pick("thumbnail");
  const thumbnail = thumbnailPick.value ?? true;
  sources.thumbnail = thumbnailPick.source ?? "built-in";

  // ----- Numeric controls -----
  const numericKeys = [
    "circleSize",
    "sliderMultiplier",
    "hpDrainRate",
    "overallDifficulty",
    "approachRate",
    "sliderTickRate",
    "holdNoteRatio",
    "scrollSpeedRatio",
    "temperature",
    "topP",
  ] as const;

  const numeric: Partial<Record<(typeof numericKeys)[number], number>> = {};
  for (const key of numericKeys) {
    const picked = pick(key);
    if (picked.value !== undefined) {
      numeric[key] = picked.value;
      if (picked.source) sources[key] = picked.source;
    }
  }

  // ----- Mode-specific fields -----
  const explicit = (key: SettingKey) => sources[key] === "request";
  if (mode === "mania") {
    if (numeric.circleSize !== undefined) {
      const message = "circleSize is not used for osu!mania; use keycount instead.";
      if (explicit("circleSize")) throw new SettingsError(message);
      warnings.push(`Ignored default circleSize (${numeric.circleSize}): ${message}`);
      delete numeric.circleSize;
      delete sources.circleSize;
    }
  }

  const keycountPick = pick("keycount");
  let keycount: number | undefined;
  if (mode === "mania") {
    keycount = keycountPick.value ?? 4;
    sources.keycount = keycountPick.source ?? "built-in";
  } else if (keycountPick.value !== undefined) {
    const message = `keycount only applies to osu!mania (mode is ${modeLabel}).`;
    if (keycountPick.source === "request") throw new SettingsError(message);
    warnings.push(`Ignored default keycount (${keycountPick.value}): ${message}`);
  }

  if (mode !== "mania" && numeric.holdNoteRatio !== undefined) {
    const message = `holdNoteRatio only applies to osu!mania (mode is ${modeLabel}).`;
    if (explicit("holdNoteRatio")) throw new SettingsError(message);
    warnings.push(`Ignored default holdNoteRatio (${numeric.holdNoteRatio}): ${message}`);
    delete numeric.holdNoteRatio;
    delete sources.holdNoteRatio;
  }

  if (mode !== "taiko" && mode !== "mania" && numeric.scrollSpeedRatio !== undefined) {
    const message = `scrollSpeedRatio only applies to osu!taiko and osu!mania (mode is ${modeLabel}).`;
    if (explicit("scrollSpeedRatio")) throw new SettingsError(message);
    warnings.push(`Ignored default scrollSpeedRatio (${numeric.scrollSpeedRatio}): ${message}`);
    delete numeric.scrollSpeedRatio;
    delete sources.scrollSpeedRatio;
  }

  // ----- Descriptors -----
  const positiveRefs: DescriptorRef[] = [];
  const negativeRefs: DescriptorRef[] = [];
  const addRef = (list: DescriptorRef[], ref: DescriptorRef) => {
    const existingIndex = list.findIndex((item) => item.name === ref.name);
    if (existingIndex === -1) list.push(ref);
    else if (list[existingIndex].source === "explicit" && ref.source !== "explicit") {
      // Keep the explicit marker, but no duplicate entry.
    }
  };

  let explicitPositive: DescriptorRef[] | undefined;
  if (request.descriptors !== undefined) {
    const validated = validateExplicitDescriptors(request.descriptors, mode, modeLabel);
    if (validated.errors.length) throw new SettingsError(validated.errors.join(" "));
    warnings.push(...validated.warnings);
    explicitPositive = validated.refs;
  }
  let explicitNegative: DescriptorRef[] | undefined;
  if (request.negativeDescriptors !== undefined) {
    const validated = validateExplicitDescriptors(request.negativeDescriptors, mode, modeLabel);
    if (validated.errors.length) throw new SettingsError(validated.errors.join(" "));
    warnings.push(...validated.warnings);
    explicitNegative = validated.refs;
  }

  const stylePositive = style?.descriptors ?? [];
  const styleNegative = style?.negativeDescriptors ?? [];
  let descriptorsSource: ValueSource = "built-in";
  let negativeSource: ValueSource = "built-in";

  if (explicitPositive !== undefined || stylePositive.length > 0) {
    for (const ref of explicitPositive ?? []) addRef(positiveRefs, ref);
    for (const ref of stylePositive) addRef(positiveRefs, ref);
    descriptorsSource = explicitPositive !== undefined ? "request" : "style";
  } else {
    const inheritedSource: ValueSource | undefined = profile?.descriptors !== undefined
      ? "profile"
      : install.descriptors !== undefined
        ? "install-defaults"
        : undefined;
    const inherited = inheritedSource
      ? (profile?.descriptors ?? install.descriptors ?? [])
      : [];
    if (inheritedSource) descriptorsSource = inheritedSource;
    for (const rawName of inherited) {
      const info = getDescriptor(rawName);
      if (!info) {
        warnings.push(`Ignored default descriptor "${rawName}": not in the pinned model vocabulary.`);
        continue;
      }
      if (!info.modes.includes(mode)) {
        warnings.push(`Ignored default descriptor "${info.name}": it is not valid for ${modeLabel}.`);
        continue;
      }
      const capabilityWarning = descriptorCapabilityWarning(info);
      if (capabilityWarning) warnings.push(capabilityWarning);
      addRef(positiveRefs, toDescriptorRef(info, mode, inheritedSource, "saved default"));
    }
  }

  if (explicitNegative !== undefined || styleNegative.length > 0) {
    for (const ref of explicitNegative ?? []) addRef(negativeRefs, ref);
    for (const ref of styleNegative) addRef(negativeRefs, ref);
    negativeSource = explicitNegative !== undefined ? "request" : "style";
  } else {
    const inheritedSource: ValueSource | undefined = profile?.negativeDescriptors !== undefined
      ? "profile"
      : install.negativeDescriptors !== undefined
        ? "install-defaults"
        : undefined;
    const inherited = inheritedSource
      ? (profile?.negativeDescriptors ?? install.negativeDescriptors ?? [])
      : [];
    if (inheritedSource) negativeSource = inheritedSource;
    for (const rawName of inherited) {
      const info = getDescriptor(rawName);
      if (!info) {
        warnings.push(`Ignored avoided descriptor "${rawName}": not in the pinned model vocabulary.`);
        continue;
      }
      if (!info.modes.includes(mode)) {
        warnings.push(`Ignored avoided descriptor "${info.name}": it is not valid for ${modeLabel}.`);
        continue;
      }
      const capabilityWarning = descriptorCapabilityWarning(info);
      if (capabilityWarning) warnings.push(capabilityWarning);
      addRef(negativeRefs, toDescriptorRef(info, mode, inheritedSource, "saved default"));
    }
  }

  const descriptorNames = describeDescriptorList(positiveRefs);
  const negativeNames = describeDescriptorList(negativeRefs);
  sources.descriptors = descriptorsSource;
  sources.negativeDescriptors = negativeSource;

  const conflicts = detectDescriptorConflicts(descriptorNames, negativeNames);
  if (conflicts.length) {
    throw new SettingsError(conflicts.map((conflict) => conflict.message).join(" "));
  }

  // ----- cfgScale (auto-enable guidance when style steering is present) -----
  const cfgPick = pick("cfgScale");
  let cfgScale: number;
  let cfgSource: ValueSource;
  const hasSteering = descriptorNames.length > 0 || negativeNames.length > 0 || mapperId !== undefined;
  if (cfgPick.value !== undefined) {
    cfgScale = cfgPick.value;
    cfgSource = cfgPick.source ?? "built-in";
  } else if (hasSteering) {
    cfgScale = AUTO_STYLE_CFG_SCALE;
    cfgSource = "auto";
  } else {
    cfgScale = BUILTIN_CFG_SCALE;
    cfgSource = "built-in";
  }
  sources.cfgScale = cfgSource;
  if (negativeNames.length > 0 && cfgScale <= 1) {
    warnings.push(
      `Negative descriptors only steer generation when cfgScale is greater than 1 (currently ${cfgScale}). ` +
        `Raise cfgScale (for example 1.5) or remove cfgScale from your defaults/request.`,
    );
  }

  // ----- Output dir -----
  const outputPick = pick("outputDir");
  let outputDir: string;
  let outputSource: ValueSource;
  if (outputPick.value !== undefined) {
    outputDir = outputPick.value;
    outputSource = outputPick.source ?? "built-in";
  } else {
    outputDir = path.join(config.dataDir, "maps");
    outputSource = "built-in";
  }
  outputDir = path.resolve(locationDir, expandHome(outputDir));
  sources.outputDir = outputSource;

  // ----- Extra tags & time range -----
  let tagsPick: { value: string[] | undefined; source: ValueSource | undefined };
  if (request.tags !== undefined) tagsPick = { value: request.tags, source: "request" };
  else if (profile?.tags !== undefined) tagsPick = { value: profile.tags, source: "profile" };
  else if (install.tags !== undefined) tagsPick = { value: install.tags, source: "install-defaults" };
  else tagsPick = { value: [], source: "built-in" };
  sources.tags = tagsPick.source ?? "built-in";

  const settings: ResolvedSettings = {
    difficulty,
    mode,
    hitsounded,
    superTiming,
    year,
    mapperId,
    creator,
    version,
    seed,
    thumbnail,
    descriptors: descriptorNames,
    negativeDescriptors: negativeNames,
    cfgScale,
    ...numeric,
    outputDir,
    tags: tagsPick.value ?? [],
    startTime: request.startTime,
    endTime: request.endTime,
    sources,
    warnings,
    profileName,
    style,
  };
  if (keycount !== undefined) settings.keycount = keycount;

  return { settings, style, profileName, warnings };
}

/**
 * Resolve just the default profile mode for the style-describe tool, mirroring generation's precedence.
 */
export function defaultModeForDescribe(
  prefs: PreferencesSnapshot,
  installDefaults: DefaultSettings,
  profileOverride?: string,
): { mode: Mode; profileName: string | null; error?: string } {
  const choice = resolveRequestedProfileName(profileOverride, prefs.validation);
  if (choice.error) return { mode: "osu", profileName: null, error: choice.error };
  const profile = choice.name ? prefs.validation.profiles[choice.name] : undefined;
  return { mode: profile?.mode ?? installDefaults.mode ?? "osu", profileName: choice.name };
}

export function buildStylePreview(query: string, mode: Mode, defaultMode?: Mode) {
  return describeStyle(query, { mode, defaultMode, includeCandidates: true });
}

export { checkDescriptorModesForDefaults, DEFAULT_SETTING_KEYS };
