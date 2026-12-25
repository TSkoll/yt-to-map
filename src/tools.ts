import type { Context } from "@opencode/plugin/promise/plugin";
import type { ToolContext } from "@opencode/plugin/promise/tool";
import { Error as ToolError } from "@opencode/plugin/promise/tool";
import { loadPluginConfig } from "./core/config";
import { describeStyle } from "./core/style";
import { formatGenerateResult, formatPreferencesSummary } from "./core/format";
import { generateMap, GenerateError } from "./core/generate";
import {
  deleteProfile,
  PreferencesError,
  readPreferencesFile,
  resetProfile,
  setProfileDefaults,
  summarizePreferences,
  unsetProfileDefaults,
  useProfile,
  type PreferencesSnapshot,
} from "./core/preferences";
import { getRuntimeStatus, setupRuntime, RuntimeSetupError } from "./core/runtime";
import { defaultModeForDescribe } from "./core/settings";
import { isMode } from "./constants";
import { MODE_LABELS, MODES, type Mode, type StyleDescribeResult } from "./types";
import { runtimeLayout } from "./util/paths";

const MODE_ENUM = [...MODES];

function jsonText(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function toToolError(error: unknown, contextLabel: string): ToolError {
  if (error instanceof ToolError) return error;
  const message = errorMessage(error);
  return new ToolError({
    message: message.startsWith(contextLabel) ? message : `${contextLabel}: ${message}`,
  });
}

async function assertPermission(
  ctx: Context,
  toolContext: ToolContext,
  action: string,
  resources: string[],
  metadata?: Record<string, unknown>,
): Promise<void> {
  // Permission denials/rejections are Tool.Errors from OpenCode and must propagate untouched.
  await ctx.permission.assert({
    sessionID: toolContext.sessionID,
    agent: toolContext.agent,
    source: { type: "tool", messageID: toolContext.messageID, id: toolContext.id },
    action,
    resources,
    metadata,
  });
}

function readPreferencesOrEmpty(path: string): { snapshot: PreferencesSnapshot; note?: string } {
  try {
    return { snapshot: readPreferencesFile(path) };
  } catch (error) {
    return {
      snapshot: {
        path,
        exists: true,
        raw: {},
        validation: { version: 1, activeProfile: null, profiles: {}, diagnostics: [{ message: errorMessage(error) }] },
      },
      note: errorMessage(error),
    };
  }
}

// ---------------------------------------------------------------------------
// Shared JSON Schema fragments
// ---------------------------------------------------------------------------

const defaultSettingProperties = {
  difficulty: {
    type: "number",
    minimum: 0.1,
    maximum: 12,
    description: "Target star rating used to condition the model (e.g. 7 or 6.5). Required unless supplied by a profile or install default.",
  },
  mode: {
    type: "string",
    enum: MODE_ENUM,
    description: "Game mode: osu (standard), taiko, catch, or mania. Defaults to the selected profile/install default, otherwise osu.",
  },
  keycount: { type: "integer", minimum: 1, maximum: 18, description: "osu!mania key count (4K, 7K, ...). Only valid for mania." },
  year: { type: "integer", minimum: 2007, maximum: 2024, description: "Year style (2007-2024) to condition mapping style." },
  mapperId: { type: "integer", minimum: 1, description: "Numeric osu! mapper user ID for style conditioning. Do not guess; only use an ID supplied by the user." },
  hitsounded: { type: "boolean", description: "Whether Mapperatorinator generates hitsounds." },
  seed: { type: "integer", minimum: 0, maximum: 2147483647, description: "Random seed for reproducibility. Auto-generated and reported when omitted." },
  creator: { type: "string", description: "Beatmap creator name written to metadata (default: Mapperatorinator)." },
  version: { type: "string", description: "Difficulty name written to metadata." },
  descriptors: {
    type: "array",
    items: { type: "string" },
    description: "Exact validated Mapperatorinator style descriptors (for example 'skillset/tech', 'jumps/wide'). Use osu_describe_style to discover valid names. Providing this replaces saved default descriptors; an empty array clears them.",
  },
  negativeDescriptors: {
    type: "array",
    items: { type: "string" },
    description: "Exact validated descriptors to steer away from (classifier-free guidance). Works best with cfgScale > 1. Providing this replaces saved avoided descriptors.",
  },
  cfgScale: { type: "number", minimum: 0, maximum: 10, description: "Classifier-free guidance strength. Values > 1 strengthen style/descriptors/negative descriptors; auto-defaults to 1.5 when style steering is present." },
  circleSize: { type: "number", minimum: 0, maximum: 10, description: "Circle size (osu!standard/catch). Conditioned by the model for these modes; invalid for mania." },
  sliderMultiplier: { type: "number", minimum: 0.1, maximum: 10, description: "Global slider velocity multiplier. Conditioned for standard/catch; written to beatmap metadata." },
  hpDrainRate: { type: "number", minimum: 0, maximum: 10, description: "HP drain rate written to the final beatmap (post-generation field; not a model input)." },
  overallDifficulty: { type: "number", minimum: 0, maximum: 10, description: "OD written to the final beatmap (post-generation field; not a model input; may affect actual star rating)." },
  approachRate: { type: "number", minimum: 0, maximum: 10, description: "AR written to the final beatmap (post-generation field; not a model input; affects play feel and actual star rating)." },
  sliderTickRate: { type: "number", minimum: 0.5, maximum: 8, description: "Slider tick rate written to the final beatmap (post-generation field)." },
  holdNoteRatio: { type: "number", minimum: 0, maximum: 1, description: "osu!mania hold-note ratio 0-1 (only valid for mania; conditioned by the model)." },
  scrollSpeedRatio: { type: "number", minimum: 0, maximum: 1, description: "Scroll-speed change ratio 0-1 for osu!taiko/osu!mania (only valid for those modes)." },
  temperature: { type: "number", minimum: 0, maximum: 2, description: "Sampling temperature." },
  topP: { type: "number", minimum: 0, maximum: 1, description: "Nucleus sampling top-p." },
  superTiming: { type: "boolean", description: "Use Mapperatorinator's slower, more accurate timing generator (recommended for variable BPM/live timing)." },
  thumbnail: { type: "boolean", description: "Use the YouTube thumbnail as the beatmap background (default true). Local audio has no automatic thumbnail." },
  outputDir: { type: "string", description: "Directory for the generated .osz/.osu files. Relative paths resolve against the session directory." },
  tags: { type: "array", items: { type: "string" }, description: "Extra beatmap tags. The plugin always adds an ai-generated disclosure tag." },
};

const modeEnumDescription = MODE_ENUM.map((m) => `${m} (${MODE_LABELS[m]})`).join(", ");

const describeStyleInput = {
  type: "object",
  properties: {
    query: {
      type: "string",
      description: "Natural-language style/avoidance description, e.g. 'wide jumps with no streams'. Leave empty to list every valid descriptor for the mode.",
    },
    mode: {
      type: "string",
      enum: MODE_ENUM,
      description: `Optional game mode (${modeEnumDescription}). If omitted, unambiguous terms may infer it (e.g. chordjack -> mania); otherwise the selected profile's mode or osu is used.`,
    },
    profile: {
      type: "string",
      description: "Profile to use for the default mode, or 'none'. Defaults to the active saved profile.",
    },
    includeCatalog: {
      type: "boolean",
      description: "Also return the complete valid descriptor catalog for the resolved mode.",
    },
  },
  additionalProperties: false,
};

const preferencesInput = {
  type: "object",
  properties: {
    action: {
      type: "string",
      enum: ["show", "set", "unset", "use", "delete", "reset"],
      description: "show = view defaults/profiles; set = create or merge values into a profile; unset = remove keys; use = set active profile; delete = remove a profile; reset = clear all values in a profile.",
    },
    profile: {
      type: "string",
      description: "Profile name (lowercase letters, digits, _ or -). Defaults to 'default' for set/unset/reset and is required for use/delete. Optional for show (or 'none').",
    },
    defaults: {
      type: "object",
      description: "Values to save when action=set. Only generation defaults are allowed; source/title/artist/background/start/end/style text are per-map and cannot be saved. Descriptors must be exact valid names (resolve style text with osu_describe_style first).",
      properties: defaultSettingProperties,
      additionalProperties: false,
    },
    keys: {
      type: "array",
      items: { type: "string" },
      description: "Default field names to remove when action=unset.",
    },
  },
  required: ["action"],
  additionalProperties: false,
};

const generateMapInput = {
  type: "object",
  properties: {
    source: {
      type: "string",
      description: "A single YouTube video URL (watch/shorts/live/embed/youtu.be; no playlists or channels) or a local audio file path (.mp3/.wav/.ogg/.m4a/.flac).",
    },
    style: {
      type: "string",
      description: "Natural-language style phrase to resolve directly, e.g. 'tech map with wide jumps and no streams'. Only simple, fully recognized phrases should be passed here; for complex phrasing call osu_describe_style first and pass explicit descriptors/negativeDescriptors. Unresolved/ambiguous words fail before generation. Do not include mode or star rating words here.",
    },
    profile: {
      type: "string",
      description: "Saved profile to use instead of the active one, or 'none' to ignore saved profiles for this map.",
    },
    title: { type: "string", description: "Override the beatmap title (defaults to derived YouTube metadata or local filename)." },
    artist: { type: "string", description: "Override the beatmap artist (defaults to derived YouTube metadata or local filename)." },
    backgroundImage: { type: "string", description: "Custom .png/.jpg/.jpeg background path. Overrides the YouTube thumbnail." },
    previewTime: { type: "integer", minimum: 0, description: "Preview time in milliseconds." },
    startTime: { type: "integer", minimum: 0, description: "Optional generation range start in milliseconds." },
    endTime: { type: "integer", minimum: 0, description: "Optional generation range end in milliseconds (must exceed startTime)." },
    ...defaultSettingProperties,
  },
  required: ["source"],
  additionalProperties: false,
};

// ---------------------------------------------------------------------------
// Tool registration
// ---------------------------------------------------------------------------

export async function registerTools(ctx: Context): Promise<void> {
  await ctx.tool.transform((editor) => {
    editor.add({
      name: "osu_status",
      description:
        "Check whether the local osu!/Mapperatorinator generator is ready: runtime install, selected GPU backend (NVIDIA CUDA, AMD ROCm on Linux, or CPU), ffmpeg/ffprobe and other prerequisites, model cache, active defaults profile, and any configuration issues. Read-only and fast. Call this before osu_setup or osu_generate_map when you are unsure about installation or saved defaults.",
      input: { type: "object", properties: {}, additionalProperties: false },
      options: { codemode: true },
      async execute(_input, context) {
        const config = loadPluginConfig(ctx.options, ctx.location.directory);
        const layout = runtimeLayout(config.dataDir);
        const status = getRuntimeStatus(config);
        const { snapshot, note } = readPreferencesOrEmpty(layout.preferencesPath);
        const prefs = summarizePreferences(
          layout.preferencesPath,
          snapshot,
          config.installDefaults,
          config.installDefaultsErrors,
          config.optionIssues,
        );
        const content = {
          ...status,
          preferences: {
            ...prefs,
            ...(note ? { note } : {}),
            activeProfileMode: prefs.effectiveDefaults.mode ?? "osu",
            hasDefaultDifficulty: prefs.effectiveDefaults.difficulty !== undefined,
            profileNames: Object.keys(prefs.profiles),
          },
          nextStep: status.ready
            ? "Ready. Call osu_generate_map (first generation downloads ~1.7 GB of model weights)."
            : "Runtime not ready. Call osu_setup to install/repair the private runtime.",
        };
        await context.progress({ status: status.ready ? "Runtime ready" : "Runtime not installed" });
        return { content: jsonText(content), metadata: { ready: status.ready, activeProfile: prefs.activeProfile } };
      },
    });

    editor.add({
      name: "osu_setup",
      description:
        "Install or repair the plugin's private Mapperatorinator runtime under its data directory (managed uv, Python 3.13 + PyTorch 2.10 for the selected GPU backend: NVIDIA CUDA 13, AMD ROCm on Linux, or CPU when explicitly configured, pinned Mapperatorinator V32, yt-dlp with Deno/JS support). First install downloads several GB and takes minutes; it never modifies system Python. Also use updateYtDlp=true to refresh yt-dlp when YouTube downloads fail. Requires a supported NVIDIA CUDA or AMD ROCm (Linux) GPU, or plugin option gpuBackend set to cpu (very slow), plus ffmpeg/ffprobe, git, tar and roughly 8+ GB free disk (16+ GB for ROCm).",
      input: {
        type: "object",
        properties: {
          updateYtDlp: {
            type: "boolean",
            description: "Update yt-dlp and its YouTube JS support inside the existing runtime; fast, and does not reinstall models or PyTorch.",
          },
          repair: {
            type: "boolean",
            description: "Reinstall Mapperatorinator source and both Python environments even if the runtime appears ready. Keeps downloads/caches and generated maps.",
          },
        },
        additionalProperties: false,
      },
      options: { codemode: true },
      async execute(input, context) {
        const args = (input ?? {}) as { updateYtDlp?: boolean; repair?: boolean };
        await assertPermission(ctx, context, "osu_setup", ["runtime"], {
          updateYtDlp: Boolean(args.updateYtDlp),
          repair: Boolean(args.repair),
        });
        const config = loadPluginConfig(ctx.options, ctx.location.directory);
        try {
          const result = await setupRuntime({
            config,
            locationDir: ctx.location.directory,
            updateYtDlp: args.updateYtDlp === true,
            repair: args.repair === true,
            signal: context.signal,
            progress: async (metadata) => {
              await context.progress(metadata);
            },
          });
          return {
            content: jsonText({
              ok: true,
              message: result.message,
              alreadyReady: result.alreadyReady,
              logPath: result.logPath,
              runtime: result.state,
              dataDir: config.dataDir,
            }),
            metadata: { ok: true, logPath: result.logPath },
          };
        } catch (error) {
          if (error instanceof RuntimeSetupError) {
            throw new ToolError({
              message: `${error.message}${error.logPath ? `\nSetup log: ${error.logPath}` : ""}`,
              metadata: { logPath: error.logPath ?? null },
            });
          }
          throw toToolError(error, "Runtime setup failed");
        }
      },
    });

    editor.add({
      name: "osu_describe_style",
      description:
        "Translate a natural-language osu! mapping style request (for example 'tech map', 'wide jumps with no streams', 'chordjack map') into exact validated Mapperatorinator descriptors, negative descriptors and suggested controls. Read-only, no GPU. Also returns related valid candidates, ambiguity/conflict/unsupported reports, and can list the full descriptor catalog for a mode. Use it whenever a user describes style or avoidance, then pass the resulting names to osu_generate_map; ask the user when ambiguous, and never invent descriptor names.",
      input: describeStyleInput,
      options: { codemode: true },
      async execute(input, context) {
        const args = (input ?? {}) as {
          query?: string;
          mode?: string;
          profile?: string;
          includeCatalog?: boolean;
        };
        if (args.mode !== undefined && !isMode(args.mode)) {
          throw new ToolError({ message: "mode must be one of: osu, taiko, catch, mania." });
        }
        const config = loadPluginConfig(ctx.options, ctx.location.directory);
        const layout = runtimeLayout(config.dataDir);
        const { snapshot, note } = readPreferencesOrEmpty(layout.preferencesPath);
        let profileName: string | null = null;
        let defaultMode: Mode = config.installDefaults.mode ?? "osu";
        if (args.profile && args.profile !== "none") {
          const normalized = args.profile.trim().toLowerCase();
          const found = defaultModeForDescribe(snapshot, config.installDefaults, normalized);
          if (found.error) throw new ToolError({ message: found.error + (note ? ` (${note})` : "") });
          profileName = found.profileName;
          defaultMode = found.mode;
        } else if (args.profile !== "none") {
          const found = defaultModeForDescribe(snapshot, config.installDefaults);
          profileName = found.profileName;
          defaultMode = found.mode;
        }
        const described: StyleDescribeResult = describeStyle(args.query ?? "", {
          mode: args.mode as Mode | undefined,
          defaultMode,
          includeCatalog: args.includeCatalog === true,
          includeCandidates: true,
        });
        const content = {
          ...described,
          profile: profileName,
          profileDefaultMode: defaultMode,
          notes: [
            ...(note ? [note] : []),
            "Descriptors are style conditioning, not guaranteed layout commands. Explicit valid descriptor names may also be passed directly to osu_generate_map.",
            "Resolve ambiguity with the user before generating. Never pass unresolved/unsupported phrasing as a style string.",
          ],
        };
        await context.progress({ status: described.message ?? "Style resolved" });
        return { content: jsonText(content), metadata: { mode: described.mode, descriptors: described.descriptors.length } };
      },
    });

    editor.add({
      name: "osu_generate_map",
      description:
        "Generate a local osu! beatmap (.osz) from one YouTube video URL or a local audio file using Mapperatorinator V32. Runs on the local NVIDIA/AMD GPU (or configured CPU backend; several minutes on GPU, much slower on CPU; first run downloads ~1.7 GB of model weights) and streams progress; cancellation stops the process tree. Applies personal defaults in this order: explicit request > style-suggested controls > selected saved profile > install options.defaults > built-in. Returns the .osz path, target vs actual star rating, applied descriptors/controls, warnings and logs. It never imports into osu!. Before calling: extract explicit controls from the user's request, resolve style wording with osu_describe_style, and check osu_status (run osu_setup if not ready).",
      input: generateMapInput,
      options: { codemode: true },
      async execute(input, context) {
        const args = (input ?? {}) as Record<string, unknown>;
        await assertPermission(ctx, context, "osu_generate", [String(args.source ?? "*")], {
          source: typeof args.source === "string" ? args.source : undefined,
          profile: typeof args.profile === "string" ? args.profile : undefined,
          style: typeof args.style === "string" ? args.style : undefined,
        });
        const config = loadPluginConfig(ctx.options, ctx.location.directory);
        try {
          const result = await generateMap(args, {
            config,
            locationDir: ctx.location.directory,
            signal: context.signal,
            progress: async (metadata) => {
              await context.progress(metadata);
            },
          });
          return {
            content: formatGenerateResult(result),
            metadata: {
              oszPath: result.oszPath,
              osuPath: result.osuPath,
              targetStarRating: result.settings.targetStarRating,
              actualStarRating: result.settings.actualStarRating,
              descriptors: result.style.descriptors.map((d) => d.name),
              negativeDescriptors: result.style.negativeDescriptors.map((d) => d.name),
              seed: result.settings.seed,
              logPath: result.logPath,
            },
          };
        } catch (error) {
          if (error instanceof GenerateError) {
            throw new ToolError({
              message: error.message,
              metadata: { logPath: error.logPath ?? null, jobDir: error.jobDir ?? null },
            });
          }
          throw toToolError(error, "Map generation failed");
        }
      },
    });

    editor.add({
      name: "osu_preferences",
      description:
        "Show and manage personal Mapperatorinator defaults. Profiles hold reusable non-source-specific generation defaults (creator, difficulty, year, mode/keycount, validated style/avoided descriptors, cfgScale, gameplay/engine controls, outputDir). Precedence at generation time: explicit per-map request > active/selected profile > plugin options.defaults > built-in. Use only when the user explicitly asks to remember/show/change defaults or names a saved profile for one map; never save 'for this map' settings. Resolve style phrases with osu_describe_style before saving descriptors. If action=set replaces existing values, confirm the change with the user first when it is destructive or surprising.",
      input: preferencesInput,
      options: { codemode: true },
      async execute(input, context) {
        const args = (input ?? {}) as {
          action?: string;
          profile?: string;
          defaults?: Record<string, unknown>;
          keys?: string[];
        };
        const action = args.action;
        if (!action || !["show", "set", "unset", "use", "delete", "reset"].includes(action)) {
          throw new ToolError({ message: "action must be one of: show, set, unset, use, delete, reset." });
        }
        if (action !== "show") {
          const resource = args.profile ?? (action === "show" ? "*" : "default");
          await assertPermission(ctx, context, "osu_preferences", [resource], { action });
        }
        const config = loadPluginConfig(ctx.options, ctx.location.directory);
        const layout = runtimeLayout(config.dataDir);
        let snapshot: PreferencesSnapshot;
        let resultProfile: string | undefined = args.profile;
        let message = "";
        let mutationWarnings: string[] = [];

        try {
          if (action === "show") {
            snapshot = readPreferencesFile(layout.preferencesPath);
            message = "Loaded preferences.";
          } else if (action === "set") {
            const mutated = setProfileDefaults(
              layout.preferencesPath,
              args.profile,
              args.defaults,
              config.installDefaults,
            );
            snapshot = mutated.snapshot;
            resultProfile = mutated.profile;
            message = mutated.message;
            mutationWarnings = mutated.warnings;
          } else if (action === "unset") {
            const mutated = unsetProfileDefaults(layout.preferencesPath, args.profile, args.keys);
            snapshot = mutated.snapshot;
            resultProfile = mutated.profile;
            message = mutated.message;
            mutationWarnings = mutated.warnings;
          } else if (action === "use") {
            if (!args.profile) throw new PreferencesError("profile is required for action=use.");
            const mutated = useProfile(layout.preferencesPath, args.profile);
            snapshot = mutated.snapshot;
            resultProfile = mutated.profile;
            message = mutated.message;
          } else if (action === "delete") {
            if (!args.profile) throw new PreferencesError("profile is required for action=delete.");
            const mutated = deleteProfile(layout.preferencesPath, args.profile);
            snapshot = mutated.snapshot;
            resultProfile = mutated.profile;
            message = mutated.message;
          } else {
            const mutated = resetProfile(layout.preferencesPath, args.profile);
            snapshot = mutated.snapshot;
            resultProfile = mutated.profile;
            message = mutated.message;
          }
        } catch (error) {
          if (error instanceof PreferencesError) throw new ToolError({ message: error.message });
          throw toToolError(error, "Preferences operation failed");
        }

        const summary = summarizePreferences(
          layout.preferencesPath,
          snapshot,
          config.installDefaults,
          config.installDefaultsErrors,
          config.optionIssues,
          action === "show" ? args.profile : (resultProfile ?? args.profile),
        );
        const text =
          formatPreferencesSummary(summary) +
          (mutationWarnings.length ? `\n- Warnings: ${mutationWarnings.join(" ")}` : "") +
          "\n\n" +
          jsonText({
            message,
            warnings: mutationWarnings,
            ...summary,
          });
        return {
          content: text,
          metadata: {
            activeProfile: summary.activeProfile,
            effectiveProfile: summary.effectiveProfile,
            profiles: Object.keys(summary.profiles),
          },
        };
      },
    });
  });
}
