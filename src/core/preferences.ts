import { existsSync, readFileSync } from "node:fs";
import {
  DEFAULT_SETTING_KEYS,
  MODE_LABELS,
  type DefaultSettings,
  type Mode,
  type PreferencesFile,
  type ProfileDiagnostic,
  type SettingKey,
} from "../types";
import { writeJsonAtomic } from "../util/fs";
import { getDescriptor } from "./catalog";
import { detectDescriptorConflicts } from "./style";
import {
  normalizeProfileName,
  validateDefaults,
  validateModeCompatibility,
  validatePreferencesData,
  type PreferencesValidation,
} from "./validation";

export class PreferencesError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PreferencesError";
  }
}

export interface PreferencesSnapshot {
  path: string;
  exists: boolean;
  raw: unknown;
  validation: PreferencesValidation;
}

const EMPTY_FILE: PreferencesFile = { version: 1, activeProfile: null, profiles: {} };

export function readPreferencesFile(preferencesPath: string): PreferencesSnapshot {
  if (!existsSync(preferencesPath)) {
    return {
      path: preferencesPath,
      exists: false,
      raw: EMPTY_FILE,
      validation: { ...EMPTY_FILE, diagnostics: [] },
    };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(preferencesPath, "utf8"));
  } catch (error) {
    throw new PreferencesError(
      `Preferences file ${preferencesPath} is not valid JSON (${error instanceof Error ? error.message : String(error)}). ` +
        `Fix or remove it, then try again.`,
    );
  }
  return {
    path: preferencesPath,
    exists: true,
    raw,
    validation: validatePreferencesData(raw),
  };
}

function assertWritable(snapshot: PreferencesSnapshot): void {
  if (snapshot.validation.diagnostics.length) {
    const details = snapshot.validation.diagnostics
      .slice(0, 8)
      .map((d) => `${d.profile ? `[${d.profile}] ` : ""}${d.field ? `${d.field}: ` : ""}${d.message}`)
      .join("; ");
    throw new PreferencesError(
      `Preferences file ${snapshot.path} has validation problems and was not modified. ` +
        `Fix it by hand or remove it first. Details: ${details}`,
    );
  }
}

function saveValidation(preferencesPath: string, validation: PreferencesValidation): PreferencesSnapshot {
  const file: PreferencesFile = {
    version: 1,
    activeProfile: validation.activeProfile,
    profiles: validation.profiles,
  };
  writeJsonAtomic(preferencesPath, file);
  return {
    path: preferencesPath,
    exists: true,
    raw: file,
    validation: { ...validation, diagnostics: [] },
  };
}

export function resolveRequestedProfileName(
  requested: string | undefined,
  validation: PreferencesValidation,
): { name: string | null; error?: string } {
  if (requested === "none") return { name: null };
  if (requested !== undefined) {
    if (!Object.prototype.hasOwnProperty.call(validation.profiles, requested)) {
      const available = Object.keys(validation.profiles);
      return {
        name: null,
        error:
          `Profile "${requested}" does not exist. ` +
          (available.length ? `Available profiles: ${available.join(", ")}.` : "No saved profiles exist yet.") +
          ` Use osu_preferences set to create it, or pass profile "none" to ignore saved profiles.`,
      };
    }
    return { name: requested };
  }
  const active = validation.activeProfile;
  if (active && Object.prototype.hasOwnProperty.call(validation.profiles, active)) {
    return { name: active };
  }
  return { name: null };
}

export function checkDescriptorModesForDefaults(
  settings: DefaultSettings,
  mode: Mode,
): string[] {
  const errors: string[] = [];
  const label = MODE_LABELS[mode];
  for (const [field, list] of [
    ["descriptors", settings.descriptors],
    ["negativeDescriptors", settings.negativeDescriptors],
  ] as const) {
    for (const name of list ?? []) {
      const info = getDescriptor(name);
      if (!info) {
        errors.push(`${field} contains unknown descriptor "${name}".`);
        continue;
      }
      if (!info.modes.includes(mode)) {
        errors.push(
          `${field} contains "${info.name}", which is not valid for ${label}. ` +
            `Set "mode" in this profile to the matching mode or remove the descriptor.`,
        );
      }
    }
  }
  return errors;
}

export interface ProfileMutationResult {
  snapshot: PreferencesSnapshot;
  profile?: string;
  warnings: string[];
  message: string;
}

export function setProfileDefaults(
  preferencesPath: string,
  profileInput: string | undefined,
  rawPatch: unknown,
  installDefaults: DefaultSettings,
): ProfileMutationResult {
  const rawName = profileInput ?? "default";
  const name = normalizeProfileName(rawName);
  if (!name) {
    throw new PreferencesError(
      `Invalid profile name "${rawName}". Use lowercase letters, digits, "_" or "-" (max 32 characters).`,
    );
  }
  const validation = validateDefaults(rawPatch, `profile "${name}"`);
  if (validation.errors.length) {
    throw new PreferencesError(`Invalid profile values: ${validation.errors.join(" ")}`);
  }
  if (!Object.keys(validation.value).length) {
    throw new PreferencesError("No default values were provided to save.");
  }

  const snapshot = readPreferencesFile(preferencesPath);
  assertWritable(snapshot);
  const existing = snapshot.validation.profiles[name] ?? {};
  const merged: DefaultSettings = { ...existing, ...validation.value };
  const mode = merged.mode ?? installDefaults.mode ?? "osu";
  const descriptorErrors = checkDescriptorModesForDefaults(merged, mode);
  if (descriptorErrors.length) {
    throw new PreferencesError(
      `Profile values are not valid for its effective mode (${MODE_LABELS[mode]}): ${descriptorErrors.join(" ")}`,
    );
  }
  const conflicts = detectDescriptorConflicts(merged.descriptors ?? [], merged.negativeDescriptors ?? []);
  if (conflicts.length) {
    throw new PreferencesError(`Profile values conflict: ${conflicts.map((conflict) => conflict.message).join(" ")}`);
  }
  const modeCompat = validateModeCompatibility(merged, mode, "defaults");
  const warnings = [...modeCompat.warnings, ...validation.warnings];

  const profiles = { ...snapshot.validation.profiles, [name]: merged };
  const activeProfile =
    snapshot.validation.activeProfile && profiles[snapshot.validation.activeProfile]
      ? snapshot.validation.activeProfile
      : name;
  const updated = saveValidation(preferencesPath, {
    version: 1,
    activeProfile,
    profiles,
    diagnostics: [],
  });
  return {
    snapshot: updated,
    profile: name,
    warnings,
    message: `Saved ${Object.keys(validation.value).length} default field(s) to profile "${name}".`,
  };
}

export function unsetProfileDefaults(
  preferencesPath: string,
  profileInput: string | undefined,
  keysInput: unknown,
): ProfileMutationResult {
  const rawName = profileInput ?? "default";
  const name = normalizeProfileName(rawName);
  if (!name) throw new PreferencesError(`Invalid profile name "${rawName}".`);
  if (!Array.isArray(keysInput) || keysInput.length === 0) {
    throw new PreferencesError("keys must be a non-empty array of setting names to remove.");
  }
  const keys: SettingKey[] = [];
  const errors: string[] = [];
  for (const raw of keysInput) {
    if (typeof raw !== "string" || !(DEFAULT_SETTING_KEYS as readonly string[]).includes(raw)) {
      errors.push(`Unknown default key "${String(raw)}". Valid keys: ${DEFAULT_SETTING_KEYS.join(", ")}.`);
    } else if (!keys.includes(raw as SettingKey)) keys.push(raw as SettingKey);
  }
  if (errors.length) throw new PreferencesError(errors.join(" "));

  const snapshot = readPreferencesFile(preferencesPath);
  assertWritable(snapshot);
  if (!Object.prototype.hasOwnProperty.call(snapshot.validation.profiles, name)) {
    throw new PreferencesError(`Profile "${name}" does not exist.`);
  }
  const existing = snapshot.validation.profiles[name];
  const removed: string[] = [];
  const notSet: string[] = [];
  for (const key of keys) {
    if (key in existing) {
      delete existing[key];
      removed.push(key);
    } else notSet.push(key);
  }
  const profiles = { ...snapshot.validation.profiles, [name]: existing };
  const activeProfile =
    snapshot.validation.activeProfile && profiles[snapshot.validation.activeProfile]
      ? snapshot.validation.activeProfile
      : snapshot.validation.activeProfile && snapshot.validation.activeProfile !== name
        ? snapshot.validation.activeProfile
        : null;
  const updated = saveValidation(preferencesPath, {
    version: 1,
    activeProfile,
    profiles,
    diagnostics: [],
  });
  return {
    snapshot: updated,
    profile: name,
    warnings: [],
    message:
      `Removed ${removed.length} default(s) from profile "${name}"` +
      (removed.length ? `: ${removed.join(", ")}.` : ".") +
      (notSet.length ? ` Not set: ${notSet.join(", ")}.` : ""),
  };
}

export function useProfile(preferencesPath: string, profileInput: string): ProfileMutationResult {
  const name = normalizeProfileName(profileInput);
  if (!name) throw new PreferencesError(`Invalid profile name "${profileInput}".`);
  const snapshot = readPreferencesFile(preferencesPath);
  assertWritable(snapshot);
  if (!Object.prototype.hasOwnProperty.call(snapshot.validation.profiles, name)) {
    const available = Object.keys(snapshot.validation.profiles);
    throw new PreferencesError(
      `Profile "${name}" does not exist.` + (available.length ? ` Available: ${available.join(", ")}.` : ""),
    );
  }
  const updated = saveValidation(preferencesPath, {
    version: 1,
    activeProfile: name,
    profiles: snapshot.validation.profiles,
    diagnostics: [],
  });
  return { snapshot: updated, profile: name, warnings: [], message: `Active profile set to "${name}".` };
}

export function deleteProfile(preferencesPath: string, profileInput: string): ProfileMutationResult {
  const name = normalizeProfileName(profileInput);
  if (!name) throw new PreferencesError(`Invalid profile name "${profileInput}".`);
  const snapshot = readPreferencesFile(preferencesPath);
  assertWritable(snapshot);
  if (!Object.prototype.hasOwnProperty.call(snapshot.validation.profiles, name)) {
    throw new PreferencesError(`Profile "${name}" does not exist.`);
  }
  const profiles = { ...snapshot.validation.profiles };
  delete profiles[name];
  let activeProfile = snapshot.validation.activeProfile;
  if (activeProfile === name) {
    activeProfile = Object.prototype.hasOwnProperty.call(profiles, "default") ? "default" : null;
  }
  const updated = saveValidation(preferencesPath, { version: 1, activeProfile, profiles, diagnostics: [] });
  return {
    snapshot: updated,
    profile: name,
    warnings: [],
    message: `Deleted profile "${name}".${activeProfile ? ` Active profile is now "${activeProfile}".` : " No active profile is selected."}`,
  };
}

export function resetProfile(preferencesPath: string, profileInput: string | undefined): ProfileMutationResult {
  const rawName = profileInput ?? "default";
  const name = normalizeProfileName(rawName);
  if (!name) throw new PreferencesError(`Invalid profile name "${rawName}".`);
  const snapshot = readPreferencesFile(preferencesPath);
  assertWritable(snapshot);
  if (!Object.prototype.hasOwnProperty.call(snapshot.validation.profiles, name)) {
    throw new PreferencesError(`Profile "${name}" does not exist.`);
  }
  const profiles = { ...snapshot.validation.profiles, [name]: {} };
  const updated = saveValidation(preferencesPath, {
    version: 1,
    activeProfile: snapshot.validation.activeProfile,
    profiles,
    diagnostics: [],
  });
  return { snapshot: updated, profile: name, warnings: [], message: `Cleared all defaults from profile "${name}".` };
}

/** Merge the selected saved profile over install defaults without resolving built-in defaults. */
export function mergeStoredDefaults(
  installDefaults: DefaultSettings,
  profile: DefaultSettings | undefined,
): DefaultSettings {
  return { ...installDefaults, ...(profile ?? {}) };
}

export interface PreferencesSummary {
  preferencesPath: string;
  exists: boolean;
  activeProfile: string | null;
  profiles: Record<string, DefaultSettings>;
  installDefaults: DefaultSettings;
  installDefaultsErrors: string[];
  optionIssues: string[];
  effectiveDefaults: DefaultSettings;
  effectiveProfile: string | null;
  diagnostics: ProfileDiagnostic[];
  notes: string[];
}

export function summarizePreferences(
  preferencesPath: string,
  snapshot: PreferencesSnapshot,
  installDefaults: DefaultSettings,
  installDefaultsErrors: string[],
  optionIssues: string[],
  profileOverride?: string,
): PreferencesSummary {
  const { validation } = snapshot;
  const diagnostics = [...validation.diagnostics];
  const notes: string[] = [];

  let effectiveProfile: string | null = null;
  if (profileOverride === "none") {
    effectiveProfile = null;
    notes.push('profile "none" selected: saved profiles are ignored for this view.');
  } else if (profileOverride !== undefined) {
    if (Object.prototype.hasOwnProperty.call(validation.profiles, profileOverride)) effectiveProfile = profileOverride;
    else notes.push(`Profile "${profileOverride}" does not exist.`);
  } else if (validation.activeProfile) {
    if (Object.prototype.hasOwnProperty.call(validation.profiles, validation.activeProfile)) {
      effectiveProfile = validation.activeProfile;
    } else {
      notes.push(
        `activeProfile "${validation.activeProfile}" does not exist; it was ignored. ` +
          `Use osu_preferences use <profile> or set to repair.`,
      );
    }
  }

  const effectiveDefaults = mergeStoredDefaults(
    installDefaults,
    effectiveProfile ? validation.profiles[effectiveProfile] : undefined,
  );

  return {
    preferencesPath,
    exists: snapshot.exists,
    activeProfile: validation.activeProfile,
    profiles: validation.profiles,
    installDefaults,
    installDefaultsErrors,
    optionIssues,
    effectiveDefaults,
    effectiveProfile,
    diagnostics,
    notes,
  };
}

export function describePreferencesWithIssues(
  preferencesPath: string,
  installDefaults: DefaultSettings,
  installDefaultsErrors: string[],
  optionIssues: string[],
): PreferencesSummary {
  const snapshot = readPreferencesFile(preferencesPath);
  return summarizePreferences(
    preferencesPath,
    snapshot,
    installDefaults,
    installDefaultsErrors,
    optionIssues,
  );
}


