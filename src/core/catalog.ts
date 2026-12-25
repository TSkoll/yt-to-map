import { readFileSync } from "node:fs";
import { BUNDLED_DESCRIPTORS_PATH, isMode } from "../constants";
import type { CatalogEntry, DescriptorInfo, DescriptorRef, Mode } from "../types";
import { MODE_LABELS, MODES } from "../types";

interface DescriptorFile {
  schemaVersion: number;
  count: number;
  tags: DescriptorInfo[];
}

let cachedCatalog: DescriptorInfo[] | undefined;
let cachedByExact: Map<string, DescriptorInfo> | undefined;
let cachedByLoose: Map<string, DescriptorInfo> | undefined;

export function getCatalog(): DescriptorInfo[] {
  if (!cachedCatalog) {
    const parsed = JSON.parse(readFileSync(BUNDLED_DESCRIPTORS_PATH, "utf8")) as DescriptorFile;
    cachedCatalog = parsed.tags;
    cachedByExact = new Map(parsed.tags.map((tag) => [tag.name, tag]));
    cachedByLoose = new Map(parsed.tags.map((tag) => [tag.name.trim().toLowerCase(), tag]));
  }
  return cachedCatalog;
}

export function getDescriptor(input: string): DescriptorInfo | undefined {
  getCatalog();
  return cachedByExact?.get(input) ?? cachedByLoose?.get(input.trim().toLowerCase());
}

export function describeForMode(info: DescriptorInfo, mode: Mode): string {
  return info.descriptions[mode] || info.description || "";
}

export function isDescriptorValidForMode(info: DescriptorInfo, mode: Mode): boolean {
  return info.modes.includes(mode);
}

export function catalogForMode(mode: Mode): DescriptorInfo[] {
  return getCatalog().filter((tag) => tag.modes.includes(mode));
}

export function toDescriptorRef(
  info: DescriptorInfo,
  mode: Mode,
  source?: string,
  reason?: string,
): DescriptorRef {
  const ref: DescriptorRef = {
    name: info.name,
    label: info.label,
    group: info.group,
    description: describeForMode(info, mode),
    modes: info.modes,
  };
  if (source !== undefined) ref.source = source;
  if (reason !== undefined) ref.reason = reason;
  return ref;
}

const NOT_GENERATED = new Set([
  "additions/combo colours",
  "additions/custom skin",
  "additions/keysounds",
  "gimmick/storyboard",
  "gimmick/video",
  "gimmick/tag",
  "meta/collab",
  "meta/mega collab",
  "meta/multi-song",
  "context/custom song",
  "context/mapping contest",
  "context/tournament custom",
]);

const NOT_GENERATED_REASONS: Record<string, string> = {
  "additions/combo colours": "Mapperatorinator does not generate colourhax or combo-colour scripts.",
  "additions/custom skin": "Mapperatorinator does not create or bundle a custom skin.",
  "additions/keysounds": "Mapperatorinator does not generate pitched per-object keysounds.",
  "gimmick/storyboard": "Mapperatorinator does not create a storyboard.",
  "gimmick/video": "Mapperatorinator does not create or map background video.",
  "gimmick/tag": "Mapperatorinator does not design multiplayer tag-mode maps.",
  "meta/collab": "Mapperatorinator creates a single-difficulty map, not a collab set.",
  "meta/mega collab": "Mapperatorinator creates a single-difficulty map, not a mega collab set.",
  "meta/multi-song": "Mapperatorinator generates maps for one audio file, not multi-song compilations.",
  "context/custom song": "This tag describes the song's origin; it cannot create a custom song.",
  "context/mapping contest": "This tag describes map context and does not change generation into a contest entry.",
  "context/tournament custom": "This tag describes map context; it cannot guarantee tournament-custom presentation.",
};

const SONG_OR_CONTEXT_GROUPS = new Set(["meta", "context"]);
const SONG_OR_CONTEXT_EXTRAS = new Set([
  "additions/combo colours",
  "additions/custom skin",
  "additions/keysounds",
  "additions/hitsounds",
]);

export function descriptorCapability(name: string): CatalogEntry["capability"] {
  const info = getDescriptor(name);
  if (!info) return "song-or-context";
  if (NOT_GENERATED.has(name)) return "not-generated";
  if (SONG_OR_CONTEXT_GROUPS.has(info.group) || SONG_OR_CONTEXT_EXTRAS.has(name)) return "song-or-context";
  return "gameplay-style";
}

export function descriptorCapabilityWarning(info: DescriptorInfo): string | undefined {
  if (NOT_GENERATED.has(info.name)) {
    return (
      `"${info.name}" is a valid conditioning tag, but it cannot make the generator create that asset. ` +
      (NOT_GENERATED_REASONS[info.name] ?? "It only nudges the generated style.")
    );
  }
  if (SONG_OR_CONTEXT_GROUPS.has(info.group) || SONG_OR_CONTEXT_EXTRAS.has(info.name)) {
    return `"${info.name}" describes the song or release context and is only a soft conditioning hint; it does not change generation features directly.`;
  }
  return undefined;
}

export function isNotGeneratedDescriptor(name: string): boolean {
  return NOT_GENERATED.has(name);
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  const curr = new Array<number>(b.length + 1);
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= b.length; j++) prev[j] = curr[j];
  }
  return prev[b.length];
}

export function suggestDescriptors(input: string, mode?: Mode, limit = 4): string[] {
  const needle = input.trim().toLowerCase();
  const pool = (mode ? catalogForMode(mode) : getCatalog()).map((tag) => tag.name);
  const scored = pool.map((name) => {
    const lower = name.toLowerCase();
    const noPrefix = lower.slice(lower.indexOf("/") + 1);
    let score = levenshtein(needle, lower);
    if (lower.includes(needle) || needle.includes(noPrefix)) score = Math.min(score, 1);
    if (noPrefix === needle) score = 0;
    return { name, score };
  });
  return scored
    .sort((a, b) => a.score - b.score || a.name.localeCompare(b.name))
    .slice(0, limit)
    .map((entry) => entry.name);
}

export interface DescriptorValidationResult {
  canonical: string[];
  refs: DescriptorRef[];
  errors: string[];
  warnings: string[];
}

/**
 * Validate explicit descriptor names against the exact model vocabulary and mode.
 * Non-generated/context tags are accepted when explicit, with a warning.
 */
export function validateExplicitDescriptors(
  names: unknown,
  mode: Mode,
  modeLabel: string,
): DescriptorValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const canonical: string[] = [];
  const refs: DescriptorRef[] = [];

  if (!Array.isArray(names)) {
    return { canonical, refs, errors: ["Descriptor list must be an array of strings."], warnings };
  }
  if (names.length > 64) {
    errors.push("Too many descriptors (maximum 64).");
  }

  const seen = new Set<string>();
  for (const raw of names) {
    if (typeof raw !== "string" || !raw.trim()) {
      errors.push("Descriptor names must be non-empty strings.");
      continue;
    }
    const info = getDescriptor(raw);
    if (!info) {
      const suggestions = suggestDescriptors(raw, mode);
      errors.push(
        `Unknown descriptor "${raw}".${suggestions.length ? ` Closest valid names: ${suggestions.join(", ")}.` : ""}`,
      );
      continue;
    }
    if (!info.modes.includes(mode)) {
      const elsewhere = info.modes.map((m) => `${m} (${MODE_LABELS[m]})`).join(", ");
      errors.push(
        `Descriptor "${info.name}" is not available for ${modeLabel}; it is valid for: ${elsewhere}.`,
      );
      continue;
    }
    if (seen.has(info.name)) continue;
    seen.add(info.name);
    canonical.push(info.name);
    refs.push(toDescriptorRef(info, mode, "explicit"));
    const warning = descriptorCapabilityWarning(info);
    if (warning) warnings.push(warning);
  }

  return { canonical, refs, errors, warnings };
}

export function normalizeLooseMode(value: unknown): Mode | undefined {
  if (isMode(value)) return value;
  if (typeof value !== "string") return undefined;
  const v = value.trim().toLowerCase();
  if (v === "osu" || v === "std" || v === "standard" || v === "osu!" || v === "osu!standard") return "osu";
  if (v === "taiko" || v === "osu!taiko") return "taiko";
  if (v === "catch" || v === "ctb" || v === "fruits" || v === "osu!catch") return "catch";
  if (v === "mania" || v === "osu!mania") return "mania";
  return undefined;
}

export { MODES };
