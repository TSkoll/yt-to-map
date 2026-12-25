# opencode-mapperatorinator

Generate local osu! beatmaps (`.osz`) from a YouTube video or a local audio file, directly from natural-language prompts in [OpenCode](https://opencode.ai).

One OpenCode V2 plugin package provides:

- a **skill** that knows how to turn requests into generation controls;
- **tools** for runtime setup, style translation, generation, and personal defaults;
- a **private, managed [Mapperatorinator](https://github.com/OliBomby/Mapperatorinator) V32 runtime** (managed Python 3.13, PyTorch CUDA, pinned upstream source, yt-dlp and Deno). Your system Python is never touched.

Example prompts:

> build me a 7★ osu map of https://www.youtube.com/watch?v=dQw4w9WgXcQ

> make a 6.2★ tech map with wide jumps and no streams from D:\Music\song.flac

> make a 4K mania map at 5★ with chordjacks, 30% long notes, OD 8 and AR 9.5

> remember that my default creator is foo and my default style is clean jumps with 1.5 guidance

The result is a ready-to-import `.osz` with its real star rating calculated and reported. The plugin never writes into your osu! installation and never posts maps anywhere.

> **Disclaimer:** This project is intended for **local, personal use only**. It is not designed or intended to be hosted as a public or multi-user service. You are responsible for having the rights to any audio you map, complying with YouTube's terms and applicable law, and disclosing AI assistance when sharing beatmaps.

## Requirements

- **OpenCode V2** (tested with 2.6.7 / `@opencode/plugin` 2.6.7).
- **Windows 10/11 x64 or Linux x64.** macOS is not supported in this version.
- **NVIDIA GPU with a working CUDA driver.** PyTorch 2.10.0 + CUDA 13.0 wheels are installed; older drivers may need an update. CPU-only and AMD ROCm setups are not supported.
- **ffmpeg and ffprobe** on `PATH` (or configured with `ffmpegPath` / `ffprobePath`).
- **git** (used by `uv` to install Mapperatorinator's `slider` dependency) and **tar**.
- **Roughly 8+ GB of free disk space** under the data directory, plus ~1.7 GB for model weights on the first generation. Setup downloads several GB (PyTorch, dependencies, Deno, tools).
- **Python is not required on the system.** The plugin installs its own private Python 3.13 runtime for Mapperatorinator and yt-dlp.

## Installation

### From GitHub

```sh
opencode plugin add github:TSkoll/yt-to-map
```

### Local development checkout

Add the package directory to your global or project OpenCode config. Local plugin paths must point at the package directory, not a single file:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "C:/Users/you/Documents/programming/opencode-youtube-to-mapperatorinator",
      "options": {
        "dataDir": "C:/Users/you/AppData/Local/opencode-mapperatorinator",
        "defaults": {
          "creator": "YourOsuName"
        }
      }
    }
  ]
}
```

`opencode plugin add` adds a plain package string. To use plugin options, replace that entry with the object form above in `~/.config/opencode/opencode.json(c)` (or a project config). OpenCode reloads plugin/config changes automatically.

After installing, just ask OpenCode for a map. On first use the skill checks readiness, offers/runs setup, installs the runtime, then generates.

### First run

1. `osu_status` reports whether the runtime is installed and whether prerequisites are satisfied.
2. `osu_setup` (if needed) installs the managed runtime. This downloads several GB and takes a few minutes.
3. The first `osu_generate_map` downloads the V32 model weights (~1.7 GB) into `<dataDir>/cache/huggingface`.
4. Later generations reuse both.

## Plugin options

Options go in the object-form plugin entry under `options`:

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `dataDir` | string | `%LOCALAPPDATA%\opencode-mapperatorinator` (Windows) or `$XDG_DATA_HOME/opencode-mapperatorinator` (Linux) | Root for the managed runtime, model cache, jobs, preferences and default maps. Relative paths resolve against the active OpenCode location. Changing this does not move an existing installation. |
| `cookiesFile` | string | — | Netscape-format `cookies.txt` passed to yt-dlp with `--cookies` for videos that require a signed-in session. |
| `ffmpegPath` | string | auto-detected on `PATH` | Explicit ffmpeg executable. |
| `ffprobePath` | string | auto-detected on `PATH` | Explicit ffprobe executable. |
| `maxDurationMinutes` | number (1–120) | `15` | Reject videos/audio longer than this. |
| `defaults` | object | `{}` | Install-time generation defaults; same fields as a saved profile (see below). |

Example:

```jsonc
{
  "package": "opencode-mapperatorinator",
  "options": {
    "dataDir": "D:/AI/opencode-mapperatorinator",
    "maxDurationMinutes": 20,
    "cookiesFile": "C:/Users/you/cookies.txt",
    "defaults": {
      "creator": "foo",
      "difficulty": 6.5,
      "year": 2020,
      "hitsounded": true,
      "cfgScale": 1.5,
      "descriptors": ["style/clean"],
      "negativeDescriptors": ["skillset/tech"],
      "outputDir": "D:/osu maps"
    }
  }
}
```

Invalid `defaults` are collected as issues and stop generation with a clear message rather than being silently ignored. Missing `cookiesFile` only matters when downloading from YouTube.

## Tools

| Tool | Purpose |
| --- | --- |
| `osu_status` | Read-only readiness check: runtime state, GPU/driver, ffmpeg/git/tar, model cache, active defaults and configuration issues. |
| `osu_setup` | Install/repair the private runtime. `{ updateYtDlp: true }` only upgrades yt-dlp; `{ repair: true }` reinstalls the source and Python environments. |
| `osu_describe_style` | Translate natural-language style/avoidance wording into exact validated descriptors and suggested controls; also lists all valid descriptors for a mode. |
| `osu_generate_map` | Generate a map from a single YouTube URL or local audio file. |
| `osu_preferences` | Show and manage personal default profiles (`show`, `set`, `unset`, `use`, `delete`, `reset`). |

### `osu_generate_map` controls

Only `source` is structurally required; `difficulty` may come from the request, a selected profile, or plugin `defaults`. In practice the skill asks for a star rating only if none of those supplies it.

| Group | Fields |
| --- | --- |
| Source and metadata | `source`, `title`, `artist`, `creator`, `version`, `backgroundImage`, `thumbnail`, `previewTime`, `tags`, `outputDir` |
| Core conditioning | `difficulty` (target stars), `mode` (`osu` / `taiko` / `catch` / `mania`), `keycount`, `year` (2007–2024), `mapperId`, `hitsounded`, `seed` |
| Style | `style` (simple natural phrase), `descriptors` (exact names), `negativeDescriptors`, `cfgScale` |
| Gameplay conditioning | `circleSize` (std/catch), `sliderMultiplier` (std/catch conditioning), `holdNoteRatio` (mania, 0–1), `scrollSpeedRatio` (taiko/mania, 0–1) |
| Post-generation beatmap fields | `hpDrainRate`, `overallDifficulty`, `approachRate`, `sliderTickRate` |
| Engine | `temperature`, `topP`, `superTiming`, `startTime`, `endTime` (milliseconds) |

**What conditions the model vs. what is written afterward**

V32 is directly conditioned on mode, target stars, year, mapper ID, hitsounds, CS and global SV (standard/catch), keycount and hold-note ratio (mania), scroll-speed ratio (taiko/mania), descriptors and classifier-free-guidance strength. HP, OD, AR, slider tick rate, title, artist, creator, version, tags and background are written to the final `.osu` after generation. OD/AR/HP still affect how the map plays and its actual star rating, so the reported real star rating is computed from the finished map.

`difficulty` is a conditioning target, not a guarantee. The tool reports target vs. actual star rating, adds a warning when they differ by 0.5★ or more, and does not automatically regenerate; ask for another seed or an adjusted target if you want a closer result.

### Output files

- Default output: `<dataDir>/maps/<Artist - Title>/<Artist - Title (Creator) [Version]>.osz` plus an `.osu` copy. Collisions get ` (2)`, ` (3)`, etc.
- Each run keeps a job folder `<dataDir>/jobs/<timestamp>_<id>/` containing `request.json`, `effective-settings.json`, `result.json`, `generation.log`, downloaded audio/thumbnail and intermediate inference files.
- Model files are cached in `<dataDir>/cache/huggingface`; the managed env lives in `<dataDir>/runtime`.
- Every generated map includes an `ai-generated` tag. Do not remove it from generated maps. **Use this tool responsibly and always disclose AI assistance when sharing or submitting beatmaps.**

## Personal defaults and profiles

Defaults are applied in this order (highest first):

1. Explicit per-map request values.
2. Style-suggested controls (`hitsounded`, `superTiming`, `year`) from the request's style wording.
3. Selected saved profile (or the active profile when none is named).
4. Plugin option `defaults` in OpenCode config.
5. Built-in defaults.

Important merge rules:

- Scalar fields inherit individually unless the request overrides them.
- Explicit positive style (via `style` or `descriptors`) **replaces** the profile's positive style; other defaults remain.
- Explicit negative/avoid style replaces the profile's avoided descriptors. A negative-only style leaves the profile's positive style in place.
- Passing `descriptors: []` or `negativeDescriptors: []` explicitly clears inherited values. `profile: "none"` ignores saved profiles for that map (plugin `defaults` still apply).
- Mode changes drop inapplicable defaults with visible warnings (for example, mania keycount when switching to standard, or osu-only descriptors on mania).
- `cfgScale` defaults to `1.5` when any style steering (descriptors, negative descriptors, or a mapper ID) is present and no layer set a value. Negative descriptors need `cfgScale > 1`; a warning is emitted if the effective value is ≤ 1.

Profiles are stored in `<dataDir>/preferences.json` and can be managed conversationally or edited by hand:

```json
{
  "version": 1,
  "activeProfile": "default",
  "profiles": {
    "default": {
      "creator": "foo",
      "difficulty": 7.0,
      "cfgScale": 1.5,
      "descriptors": ["style/clean", "skillset/jumps"],
      "negativeDescriptors": ["skillset/streams"]
    },
    "mania": {
      "creator": "foo",
      "mode": "mania",
      "keycount": 4,
      "difficulty": 5.0,
      "holdNoteRatio": 0.3,
      "descriptors": ["style/chordjack"]
    }
  }
}
```

Ask OpenCode things like:

- “Show my Mapperatorinator defaults.”
- “Set my default creator to foo, default difficulty 7★, and default style clean jumps.”
- “Create a mania profile: 4K, 5★, 30% long notes, chordjack.”
- “Use my mania profile for this map.” / “Make mania my active profile.”
- “Forget my default year.” / “Delete my mania profile.” / “Reset my default profile.”

The agent only saves defaults when you explicitly ask. Saving a profile merges into it; style text is resolved to exact validated descriptors before saving. Descriptors invalid for a profile's effective mode are rejected at save time. Hand-edited files with invalid fields are reported by `show`; the active profile must be fixed before generation, while problems in inactive profiles are warnings.

Allowed profile/`defaults` fields: `difficulty`, `mode`, `keycount`, `year`, `mapperId`, `hitsounded`, `seed`, `creator`, `version`, `descriptors`, `negativeDescriptors`, `cfgScale`, `circleSize`, `sliderMultiplier`, `hpDrainRate`, `overallDifficulty`, `approachRate`, `sliderTickRate`, `holdNoteRatio`, `scrollSpeedRatio`, `temperature`, `topP`, `superTiming`, `thumbnail`, `outputDir`, `tags`.

Source-specific values are per-map only and cannot be defaults: `source`, `title`, `artist`, `backgroundImage`, `previewTime`, `style` text, `startTime`, `endTime`.

## Style descriptors

V32's descriptor vocabulary is fixed at **122 exact names** with mode scopes. The catalog in `runtime/descriptors.json` is generated from Mapperatorinator's pinned `datasets/tags_2026.json` and validated against the V32 tokenizer. Unknown or wrong-mode descriptors are rejected before GPU work; upstream would otherwise silently skip them.

`osu_describe_style` is the source of truth. It combines a curated lexicon for common osu! phrasing with catalog search and returns:

- `descriptors` / `negativeDescriptors` — exact validated names with descriptions;
- `suggestedControls` — e.g. `hitsounded`, `superTiming`, `year`;
- `candidates` — related valid descriptors for less common wording;
- `ambiguous` — multiple fitting interpretations (e.g. “stamina map” on standard);
- `unresolved` — words it could not map; the agent should ask or use candidates rather than guess;
- `unsupported` — features Mapperatorinator cannot produce (storyboards, custom skins, background video, combo colours, keysounds, custom hitsound samples, collab sets, medleys/compilations, contest context);
- `conflicts` — contradictory requests (low + high SV, clean + messy, hyperwalks + no hyperdashes, requesting and avoiding the same thing, etc.);
- optionally `catalog` — every valid descriptor for the resolved mode.

Examples:

| Wording | Resolved style |
| --- | --- |
| `tech map` | `skillset/tech` (+ `tech/complex snap` on taiko) |
| `wide jumps` | `skillset/jumps`, `jumps/wide` |
| `tech map with wide jumps and no streams` | positives above + `skillset/tech`; negative `skillset/streams` |
| `jump map` | osu: `skillset/jumps`; mania: `style/jumpstream`; catch: `tech/jump` |
| `7K chordjack map` (7K extracted as mode/keycount) | mode mania, keycount 7, `style/chordjack` |
| `LN map` | mode mania, `style/LN mixed ` (canonical name includes a trailing space) |
| `taiko vocal map` | mode taiko, `style/vocal` |
| `catch flow map` | mode catch, `tech/flow` |
| `no hyperdashes` | mode catch, `gimmick/no hyperdashes` (a positive descriptor) |
| `old-school map` | `expression/old-style revival`, suggested year 2012 |
| `with hitsounds, variable bpm` | controls `hitsounded: true`, `superTiming: true` |

Descriptors condition style; they do not guarantee exact layouts or shapes. “No X” wording is resolved into negative descriptors (or direct controls where appropriate, such as `no hitsounds`). The single toggle `osu_describe_style` query supports mode words as hints (`taiko`, `mania`, `catch`, `standard`) when no explicit mode is supplied. For generation, prefer passing the resolved arrays. Passing a raw `style` phrase to `osu_generate_map` is strict: any ambiguous, unresolved, unsupported or conflicting wording stops before generation.

## Permissions

Plugin tools called through Code Mode check custom OpenCode permission actions:

- `osu_setup` — installing/repairing/updating the runtime.
- `osu_generate` — generating a map (resource is the source URL or audio path).
- `osu_preferences` — mutating saved profiles (resource is the profile name).

`osu_status` and `osu_describe_style` are read-only. Add rules to `opencode.json(c)` if you want approval prompts or blocks:

```jsonc
{
  "permissions": [
    { "action": "osu_setup", "resource": "*", "effect": "ask" },
    { "action": "osu_generate", "resource": "*", "effect": "ask" },
    { "action": "osu_preferences", "resource": "*", "effect": "ask" }
  ]
}
```

## Troubleshooting

- **Setup fails on prerequisites:** run `osu_status`; install missing ffmpeg/ffprobe, git or tar, update the NVIDIA driver, or free disk space. `osu_setup` returns the setup log path.
- **CUDA unavailable after install:** `osu_setup` with `{ repair: true }` reinstalls the managed environments and re-runs the CUDA probe.
- **YouTube asks for sign-in / “not a bot”:** call `osu_setup` with `{ updateYtDlp: true }` once and retry. If it persists, export a Netscape-format `cookies.txt` from a signed-in browser, set plugin option `cookiesFile`, and retry. Cookies are passed only to yt-dlp. Playlists, channels, live/upcoming streams and videos over `maxDurationMinutes` are rejected.
- **YouTube metadata mismatch:** title/artist are derived from YouTube Music fields or `Artist - Title` stripping common decoration; title-only videos fall back to the cleaned channel name. Override with `title` / `artist` in the request.
- **Generation fails with CUDA out of memory:** close other GPU applications and retry; `osu_generate_map` reports the log path and job folder.
- **“Another Mapperatorinator operation is already running”:** only one setup/generation runs at a time. Wait or cancel the running tool call. Locks left by dead processes are reclaimed automatically; otherwise remove `<dataDir>/operation.lock`.
- **Duplicate/stale lock after a crash:** verify no Mapperatorinator process is running, then delete `<dataDir>/operation.lock`.
- **Invalid preferences:** run `osu_preferences show`; fix `<dataDir>/preferences.json` or remove the file. Mutating tools refuse to overwrite an invalid hand-edited file.
- **Actual star rating differs from target:** this is expected with generative models. Actual star is computed from the finished `.osu` with `rosu-pp-py`; regenerate with another seed or adjusted target if needed.
- **Model download slow:** occurs once per cache; weights live in `<dataDir>/cache/huggingface`.

## Limitations / not included

- Export-only: always produces `.osz` + `.osu`; no direct import into osu! stable/lazer.
- Single new map per call. Remixing existing beatmaps (`add_to_beatmap`), in-context reference maps, LoRA paths and MaiMod review are not exposed.
- macOS, CPU-only, AMD ROCm, and non-x64 platforms are unsupported.
- No playlists/batch jobs, YouTube clip extraction, or custom hitsound packs.
- Some valid conditioning tags (storyboards, custom skins, video, colourhax, keysounds, collabs, multi-song) cannot make the generator create those assets. Explicitly passing them is allowed with a warning; natural-language requests for them are reported as unsupported.

## Development

Development and tests require **Node.js 22.19+**. CI runs the typecheck and unit tests on Windows and Linux with Node 22 and 24, plus a package-hygiene job.

```sh
npm install
npm run check      # TypeScript typecheck + unit tests
npm test
```

Package entrypoint: `src/index.ts` (`Plugin.define`, exports the server part). The skill is bundled from `skill/osu-map-generator/SKILL.md` and registered via `ctx.skill.transform`; tools are registered via `ctx.tool.transform`. Runtime pins live in `runtime/manifest.json`; descriptor metadata lives in `runtime/descriptors.json` (update with `node scripts/update-descriptors.mjs` when intentionally bumping the pinned model/commit).

To test locally with OpenCode, configure the package directory in a project or isolated test config and use a prompt such as:

```text
Load the osu-map-generator skill. Call osu_status and report whether the runtime is ready. Do not generate a map yet.
```

A `preferences.json` file in `dataDir` contains personal defaults only; removing it resets them. The managed runtime and model cache live under `runtime/` and `cache/` respectively and can be recreated with `osu_setup`.

## Credits and licensing

- Plugin code: MIT (see `LICENSE`).
- [Mapperatorinator](https://github.com/OliBomby/Mapperatorinator) and its V32 model by OliBomby and contributors (MIT). This plugin downloads and runs the upstream project; it does not redistribute model weights. Runtime pin: commit `da400e6aa72328a3180d8c638f104b6a86088e2a`, model `OliBomby/Mapperatorinator-v32`.
- Descriptor names/descriptions come from osu!'s user-tag metadata as shipped in Mapperatorinator's `datasets/tags_2026.json` at the pinned commit.
- PyTorch, yt-dlp, Deno, uv, Python and other dependencies retain their own licenses; setup downloads them from their official sources.
- osu! is a trademark of ppy Pty Ltd. This project is not affiliated with ppy.

You are responsible for having the rights to any audio you map and for complying with YouTube's terms and applicable law. Mapperatorinator's authors ask that AI use always be disclosed in beatmaps; the plugin adds an `ai-generated` tag for that reason.
