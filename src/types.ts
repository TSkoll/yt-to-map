import type { GpuBackendPreference } from "./core/backend";

export type { GpuBackend, GpuBackendPreference } from "./core/backend";

export type Mode = "osu" | "taiko" | "catch" | "mania";

export const MODES: readonly Mode[] = ["osu", "taiko", "catch", "mania"];

export const MODE_IDS: Record<Mode, number> = {
  osu: 0,
  taiko: 1,
  catch: 2,
  mania: 3,
};

export const MODE_LABELS: Record<Mode, string> = {
  osu: "osu!standard",
  taiko: "osu!taiko",
  catch: "osu!catch",
  mania: "osu!mania",
};

export interface DescriptorInfo {
  name: string;
  group: string;
  label: string;
  description: string;
  descriptions: Partial<Record<Mode, string>>;
  modes: Mode[];
}

export interface DescriptorRef {
  name: string;
  label: string;
  group: string;
  description: string;
  modes: Mode[];
  source?: string;
  reason?: string;
}

export interface StyleCandidate {
  label: string;
  modes: Mode[];
  descriptors?: string[];
  description?: string;
}

export interface StyleAmbiguity {
  term: string;
  message: string;
  candidates: StyleCandidate[];
}

export interface StyleUnsupported {
  term: string;
  message: string;
  alternatives?: string[];
}

export interface StyleConflict {
  message: string;
  descriptors: string[];
}

export interface StyleControlSuggestions {
  hitsounded?: boolean;
  superTiming?: boolean;
  year?: number;
}

export interface StyleResolution {
  query: string;
  mode: Mode;
  modeExplicit: boolean;
  modeInferred: boolean;
  descriptors: DescriptorRef[];
  negativeDescriptors: DescriptorRef[];
  suggestedControls: StyleControlSuggestions;
  ambiguous: StyleAmbiguity[];
  unresolved: string[];
  unsupported: StyleUnsupported[];
  conflicts: StyleConflict[];
  candidates: DescriptorRef[];
}

/** Settings that can be saved as personal defaults, install defaults, or profiles. */
export interface DefaultSettings {
  difficulty?: number;
  mode?: Mode;
  keycount?: number;
  year?: number;
  mapperId?: number;
  hitsounded?: boolean;
  seed?: number;
  creator?: string;
  version?: string;
  descriptors?: string[];
  negativeDescriptors?: string[];
  cfgScale?: number;
  circleSize?: number;
  sliderMultiplier?: number;
  hpDrainRate?: number;
  overallDifficulty?: number;
  approachRate?: number;
  sliderTickRate?: number;
  holdNoteRatio?: number;
  scrollSpeedRatio?: number;
  temperature?: number;
  topP?: number;
  superTiming?: boolean;
  thumbnail?: boolean;
  outputDir?: string;
  tags?: string[];
}

/** Full per-request generation input (tool arguments). */
export interface GenerateRequest extends DefaultSettings {
  source: string;
  title?: string;
  artist?: string;
  backgroundImage?: string;
  previewTime?: number;
  style?: string;
  profile?: string;
  startTime?: number;
  endTime?: number;
}

export type SettingKey = keyof DefaultSettings;

export const DEFAULT_SETTING_KEYS: readonly SettingKey[] = [
  "difficulty",
  "mode",
  "keycount",
  "year",
  "mapperId",
  "hitsounded",
  "seed",
  "creator",
  "version",
  "descriptors",
  "negativeDescriptors",
  "cfgScale",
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
  "superTiming",
  "thumbnail",
  "outputDir",
  "tags",
];

export const GENERATE_ONLY_KEYS = [
  "source",
  "title",
  "artist",
  "backgroundImage",
  "previewTime",
  "style",
  "profile",
  "startTime",
  "endTime",
] as const;

export type ValueSource =
  | "request"
  | "style"
  | "profile"
  | "install-defaults"
  | "built-in"
  | "derived"
  | "auto";

export interface PreferencesFile {
  version: 1;
  activeProfile: string | null;
  profiles: Record<string, DefaultSettings>;
}

export interface ProfileDiagnostic {
  profile?: string;
  field?: string;
  message: string;
}

export interface PluginConfig {
  dataDir: string;
  cookiesFile?: string;
  ffmpegPath?: string;
  ffprobePath?: string;
  gpuBackend?: GpuBackendPreference;
  maxDurationMinutes: number;
  installDefaults: DefaultSettings;
  installDefaultsErrors: string[];
  optionIssues: string[];
}

export interface ResolvedSettings {
  difficulty: number;
  mode: Mode;
  keycount?: number;
  year?: number;
  mapperId?: number;
  hitsounded: boolean;
  seed: number;
  creator: string;
  version: string;
  descriptors: string[];
  negativeDescriptors: string[];
  cfgScale: number;
  circleSize?: number;
  sliderMultiplier?: number;
  hpDrainRate?: number;
  overallDifficulty?: number;
  approachRate?: number;
  sliderTickRate?: number;
  holdNoteRatio?: number;
  scrollSpeedRatio?: number;
  temperature?: number;
  topP?: number;
  superTiming: boolean;
  thumbnail: boolean;
  outputDir: string;
  tags: string[];
  startTime?: number;
  endTime?: number;
  sources: Record<string, ValueSource>;
  warnings: string[];
  profileName: string | null;
  style?: StyleResolution;
}

export interface SongMetadata {
  title: string;
  artist: string;
  sourceTitle?: string;
  sourceArtist?: string;
  uploader?: string;
  sourceUrl?: string;
  videoId?: string;
  durationSeconds?: number;
  yearHint?: number;
}

export interface ResolvedSource {
  kind: "youtube" | "local";
  audioPath: string;
  backgroundPath?: string;
  metadata: SongMetadata;
  warnings: string[];
}

export interface MapStats {
  starRating: number | null;
  maxCombo: number | null;
  mode: string | null;
  title: string | null;
  artist: string | null;
  creator: string | null;
  version: string | null;
  tags: string | null;
  bpmMin: number | null;
  bpmMax: number | null;
  lengthSeconds: number | null;
  hitObjectCount: number | null;
  circleCount: number | null;
  sliderCount: number | null;
  spinnerCount: number | null;
  holdNoteCount: number | null;
  zip: {
    valid: boolean;
    entries: number;
    hasOsu: boolean;
    hasAudio: boolean;
    hasBackground: boolean;
    error?: string;
  };
  starRatingError?: string;
}

export interface GenerateResult {
  ok: true;
  oszPath: string;
  osuPath: string;
  outputDir: string;
  jobDir: string;
  logPath: string;
  elapsedSeconds: number;
  song: SongMetadata & {
    creator: string;
    version: string;
    yearStyle?: number;
  };
  settings: {
    mode: Mode;
    modeId: number;
    targetStarRating: number;
    actualStarRating: number | null;
    keycount?: number;
    cfgScale: number;
    seed: number;
    hitsounded: boolean;
    yearStyle?: number;
    mapperId?: number;
    circleSize?: number;
    sliderMultiplier?: number;
    hpDrainRate?: number;
    overallDifficulty?: number;
    approachRate?: number;
    sliderTickRate?: number;
    holdNoteRatio?: number;
    scrollSpeedRatio?: number;
    temperature?: number;
    topP?: number;
    superTiming: boolean;
  };
  style: {
    raw?: string;
    descriptors: DescriptorRef[];
    negativeDescriptors: DescriptorRef[];
    sources: Record<string, ValueSource>;
    warnings: string[];
  };
  map: MapStats;
  provenance: Record<string, ValueSource>;
  artifacts: {
    resultJson: string;
    requestJson: string;
    effectiveSettingsJson: string;
    log: string;
  };
  warnings: string[];
  disclosure: string;
}

export interface StyleDescribeResult extends StyleResolution {
  mode: Mode;
  explicitMode?: Mode;
  explicitModeRequested: boolean;
  catalog?: CatalogEntry[];
  queryProvided: boolean;
  message?: string;
}

export interface CatalogEntry extends DescriptorInfo {
  capability: "gameplay-style" | "song-or-context" | "not-generated";
  autoInferable: boolean;
}
