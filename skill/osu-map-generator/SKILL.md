---
name: osu! Map Generator
description: Generate local osu! beatmaps (.osz) from a YouTube video URL or local audio file with Mapperatorinator. Use for requests like "build me a 7* osu map of <url>", style-driven requests ("tech map", "jump map", "7K chordjack", "no streams"), numeric map controls, or managing personal Mapperatorinator defaults and profiles.
---

# osu! Map Generator (Mapperatorinator)

Use the plugin tools for all mapping work. Do not shell out to Mapperatorinator, Python, yt-dlp, or manually install dependencies. Output is a ready-to-import `.osz`; never try to write into an osu! installation.

## Tools

- `osu_status` — read-only readiness check, prerequisites, active defaults/profile summary.
- `osu_setup` — install/repair the private runtime, or update yt-dlp (`updateYtDlp: true`).
- `osu_describe_style` — turn natural-language style/avoidance wording into exact validated descriptors, negatives, and suggested controls; also lists valid descriptors.
- `osu_generate_map` — generate the map (long-running; streams progress; cancellable).
- `osu_preferences` — show/set/unset/use/delete/reset saved personal defaults and profiles.

## Workflow

### 1. Understand the request

Extract only what the user actually asked for:

- **Source:** one YouTube video URL or a local audio path. Playlists, channels, live streams and multi-video requests are unsupported: ask for a single video. Supported local audio: `.mp3`, `.wav`, `.ogg`, `.m4a`, `.flac`.
- **Target star rating → `difficulty`:** "7*" / "7 star" → `7`. `difficulty` is optional in the tool only because a saved profile or install default may supply it. If neither the request nor checked defaults provide it, ask the user.
- **Mode:** "osu"/"standard" → `osu` (default for an unspecified osu! map); "taiko"; "catch"/"ctb"/"fruits"; "mania". "4K"/"7K"/etc. means `mode: "mania"` plus `keycount: 4/7/...`.
- **Numeric controls:** AR/OD/CS/HP/SV/tick rate → `approachRate` / `overallDifficulty` / `circleSize` / `hpDrainRate` / `sliderMultiplier` / `sliderTickRate`. "35% LN" → `holdNoteRatio: 0.35` (mania). "scroll speed 0.4" → `scrollSpeedRatio` (taiko/mania only). "seed 1234" → `seed`. "2015 style" → `year: 2015` (2007–2024). `mapperId` only when the user supplies a numeric osu! mapper ID; never guess one from a name.
- **Range:** "from 0:30 to 1:30" → `startTime: 30000`, `endTime: 90000` (milliseconds).
- **Metadata:** explicit title/artist/creator/difficulty-name overrides → `title`, `artist`, `creator`, `version`. A custom background image → `backgroundImage`. "no thumbnail" → `thumbnail: false`; "no hitsounds" → `hitsounded: false`.
- **Output:** "save it in D:\maps" → `outputDir`.

Do not invent values the user did not give and that are not visible in defaults.

### 2. Resolve style wording with `osu_describe_style`

Whenever the request contains style, pattern, mapping-style, or avoidance wording ("tech map", "jump aim", "clean and symmetrical", "no streams", "fast techy map", "old-school"), call `osu_describe_style` with the style phrase (not the URL, star rating, key count or mode words) before generating. Pass `mode` if known; otherwise omit it so unambiguous terms can infer the mode, and the tool will use the selected profile's default mode when needed.

Common direct meanings (the tool is the source of truth):

| User wording | Typical mapping |
| --- | --- |
| tech map | `skillset/tech`; details like slider tech / aim control / finger control add the matching `tech/*` tag |
| jump map (osu) | `skillset/jumps`; "wide jumps" → also `jumps/wide` |
| jump map (mania) | `style/jumpstream`; catch → `tech/jump` |
| stream / speed / bursts / flow aim | `skillset/streams` plus the matching `streams/*` tag |
| reading / overlaps / visually dense | `skillset/reading` plus the matching `reading/*` tag |
| chordjack, handstream, LN …, rice, dump | mania `style/*` tags; generic LN → `style/LN mixed ` (keep exact name) |
| vocal, TNT, finisher/heavy, mono-heavy (taiko) | matching taiko `style/*` tag |
| wiggles, hyperwalks, antiflow, no hyperdashes (catch) | matching `tech/*` or `gimmick/*` tag |
| clean, symmetrical, geometric, grid snap | `style/clean`, `style/symmetrical`, `style/geometric`, `style/grid snap` |
| old-school / iNiS | `expression/old-style revival` / `expression/iNiS-style`, plus suggested historical year |
| variable BPM / live timing | control `superTiming: true` |
| with hitsounds / no hitsounds | control `hitsounded: true/false` |
| "no X" / "avoid X" | matching negative descriptor(s) |

After the tool returns:

- Use its exact `descriptors` and `negativeDescriptors` names (dedupe optional; preserve spelling and canonical trailing spaces such as `style/LN mixed `).
- Apply `suggestedControls` (e.g. `hitsounded`, `superTiming`, `year`) unless the user explicitly gave that setting.
- If `ambiguous` is non-empty: ask the user a short question using the listed candidates. Do not pick for them unless they say "you choose".
- If `unresolved` is non-empty: inspect `candidates` and related catalog entries. Ask the user which valid option they meant, or pass only descriptors they explicitly confirm. Never invent descriptor names.
- If `unsupported` is non-empty (storyboard, custom skin, background video, combo colours, keysounds, custom hitsounds, collab sets, medleys/compilations, contest context): explain those specific features cannot be generated and continue without them only if the user agrees. Do not pass a descriptor pretending the feature will exist.
- If `conflicts` is non-empty: show the conflict and ask the user to choose.
- Use `includeCatalog: true` (or an empty query) when you need to offer the complete valid descriptor list for a mode. Descriptors are style conditioning, not guaranteed exact layouts.

For a simple phrase that resolves cleanly, you may pass it as `style` directly to `osu_generate_map`, but passing the resolved arrays is preferred because it keeps the final choice explicit. Never combine an unresolved `style` string with guesses. If both `style` and arrays are passed, they are merged.

### 3. Check runtime and generate

- Call `osu_status` before the first generation in a session or whenever installation state is uncertain. It also shows the active profile and whether a default difficulty exists.
- If the status is not ready, call `osu_setup` (no arguments unless repairing). Tell the user that the first setup downloads several GB and takes several minutes, and the first generation downloads ~1.7 GB of model weights. If setup fails, relay the key prerequisite/driver error and the setup log path.
- If a YouTube download fails with a bot check/verification/unavailable error and the message suggests updating yt-dlp, call `osu_setup` with `updateYtDlp: true` once and retry the generation once. Do not loop retries. For persistent bot checks, tell the user to configure plugin option `cookiesFile` with a Netscape-format cookies file.
- Call `osu_generate_map` once with all parsed explicit controls, the resolved descriptor arrays, and any style-suggested controls the user did not override. Omit `profile` to use the active saved profile; pass `profile: "<name>"` for a named profile or `profile: "none"` to ignore saved profiles for this map.
- Do not call `osu_generate_map` a second time automatically to chase the target star rating.

### 4. Report the result

On success, respond concisely with:

- the `.osz` path (and `.osu` copy if helpful), saying it can be opened/double-clicked to import into osu!;
- song, difficulty name/creator, mode (and keycount for mania);
- **target vs actual star rating**; if actual differs noticeably, say so and offer regeneration with a different seed or adjusted target;
- applied style descriptors and avoided descriptors (short labels are enough);
- important controls explicitly requested or inherited from defaults, and the seed;
- any warnings;
- that the map is AI-generated with Mapperatorinator and should be disclosed as such when shared/submitted.

If generation is cancelled, say so; partial work remains in the job folder. If it fails, summarize the error, include the log path, and suggest the concrete next step from the message. Do not dump raw logs.

## Personal defaults and profiles

Defaults are layered: explicit per-map request > style-suggested controls > selected/active saved profile > OpenCode plugin `options.defaults` > built-in. A profile applies to any setting the request leaves unset. An explicit positive style replaces the profile's positive style; an explicit negative/avoid style replaces its negatives. Inapplicable defaults (e.g. a mania keycount used on standard) are dropped with a warning.

- Only manage saved defaults when the user asks to remember/show/change them, or asks to use a particular saved profile for a map. Never save defaults just because the user gave per-map settings.
- "Show my defaults" → `osu_preferences` with `action: "show"`.
- "Remember this / make this my default" → resolve any style text first, then `osu_preferences` with `action: "set"`, `profile` (default `"default"`), and validated `defaults` values. Never store raw `style` text; store the exact resolved descriptor arrays. To save mode-specific descriptors, include the matching `mode` in the profile.
- Saving merges into an existing profile. Before overwriting existing saved values the user did not explicitly ask to replace, confirm briefly.
- "Create/update my `mania` profile" → `action: "set"`, `profile: "mania"`. "Use my mania profile by default" → `action: "use"`. "For this map use my mania profile" → pass `profile: "mania"` to generation instead (do not change active profile).
- "Forget my default year" → `action: "unset"`, `profile`, `keys: ["year"]`.
- "Delete my mania profile" → `action: "delete"` after confirming. "Clear/reset my defaults" → `action: "reset"` for the named/default profile after confirming.
- A profile can store all generation controls except source-specific fields: no URL/path, title, artist, background, preview time, start/end range, raw style phrase, or source. Allowed fields include `difficulty`, `mode`, `keycount`, `year`, `mapperId`, `hitsounded`, `seed`, `creator`, `version`, `descriptors`, `negativeDescriptors`, `cfgScale`, `circleSize`, `sliderMultiplier`, `hpDrainRate`, `overallDifficulty`, `approachRate`, `sliderTickRate`, `holdNoteRatio`, `scrollSpeedRatio`, `temperature`, `topP`, `superTiming`, `thumbnail`, `outputDir`, and `tags`.
- If `osu_preferences set` returns validation errors, fix the values (or ask the user); do not bypass validation.

## Important limitations

- One YouTube video or one local audio file per run; YouTube URLs must be single public videos, not playlists/channels/livestreams. Default duration limit is 15 minutes via plugin option `maxDurationMinutes`.
- Output is `.osz` only; importing into osu! is left to the user.
- The model's target star rating is a conditioning target, not a guarantee. Report the actual star rating computed from the generated map.
- V32 conditions directly on mode, target stars, year, mapper ID, hitsounds, CS/SV (standard/catch), keycount and hold ratio (mania), scroll ratio (taiko/mania), and descriptors. HP/OD/AR/slider tick rate are written to the final `.osu` after generation and can affect play feel and actual star rating; they are not model inputs.
- The `ai-generated` tag is always included. Do not remove it. Users are responsible for having the rights to map the audio they provide.
