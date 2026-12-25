import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { buildBeatmapTags, buildHydraArgs, encodeTagPart, hydraQuote, toHydraPath } from "../src/core/hydra";
import {
  classifySource,
  cleanTitleDecoration,
  cleanUploader,
  deriveLocalMetadata,
  deriveSongMetadata,
  deriveYearHint,
  splitArtistTitle,
  type YtMetadata,
} from "../src/core/source";
import type { ResolvedSettings } from "../src/types";

test("title decoration cleaning keeps meaningful parts", () => {
  assert.equal(cleanTitleDecoration("Song (Official Video)"), "Song");
  assert.equal(cleanTitleDecoration("Song [Official Music Video]"), "Song");
  assert.equal(cleanTitleDecoration("Song (Official Audio)"), "Song");
  assert.equal(cleanTitleDecoration("Song (Lyric Video)"), "Song");
  assert.equal(cleanTitleDecoration("Song [MV]"), "Song");
  assert.equal(cleanTitleDecoration("Song (HD)"), "Song");
  assert.equal(cleanTitleDecoration("Song (4K Remaster)"), "Song");
  assert.equal(cleanTitleDecoration("Song (feat. Someone) [Official Video]"), "Song (feat. Someone)");
  assert.equal(cleanTitleDecoration("Song (Remix)"), "Song (Remix)");
  assert.equal(cleanTitleDecoration("Song | Official Video"), "Song");
  assert.equal(cleanTitleDecoration("Song - Official Video"), "Song");
  assert.equal(cleanTitleDecoration("Song (Live at Budokan)"), "Song (Live at Budokan)");
});

test("uploader and artist/title splitting helpers", () => {
  assert.equal(cleanUploader("Artist - Topic"), "Artist");
  assert.equal(cleanUploader("ArtistVEVO"), "Artist");
  assert.equal(cleanUploader("Normal Uploader"), "Normal Uploader");
  assert.equal(cleanUploader(undefined), undefined);

  assert.deepEqual(splitArtistTitle("Artist - Song"), { artist: "Artist", title: "Song" });
  assert.deepEqual(splitArtistTitle("Artist – Song – Remix"), { artist: "Artist", title: "Song – Remix" });
  assert.equal(splitArtistTitle("No delimiter here"), undefined);
  assert.equal(splitArtistTitle(" - Leading"), undefined);
});

test("YouTube metadata derivation", () => {
  const music: YtMetadata = {
    title: "Song (Official Video)",
    track: "Song",
    artist: "Artist",
    uploader: "Artist - Topic",
    duration: 245,
    id: "abc123",
    webpage_url: "https://www.youtube.com/watch?v=abc123",
    release_year: 2018,
  };
  const derivedMusic = deriveSongMetadata(music);
  assert.equal(derivedMusic.title, "Song");
  assert.equal(derivedMusic.artist, "Artist");
  assert.equal(derivedMusic.sourceTitle, "Song (Official Video)");
  assert.equal(derivedMusic.sourceArtist, "Artist");
  assert.equal(derivedMusic.videoId, "abc123");
  assert.equal(derivedMusic.durationSeconds, 245);
  assert.equal(derivedMusic.yearHint, 2018);

  const split = deriveSongMetadata({
    title: "Some Artist - Great Song (Official Video)",
    uploader: "Random Channel",
    upload_date: "20150322",
  });
  assert.equal(split.artist, "Some Artist");
  assert.equal(split.title, "Great Song");
  assert.equal(split.yearHint, 2015);
  assert.equal(split.sourceArtist, "Random Channel");

  const uploaderFallback = deriveSongMetadata({
    title: "Standalone Song [Official Audio]",
    uploader: "CoolChannel - Topic",
  });
  assert.equal(uploaderFallback.artist, "CoolChannel");
  assert.equal(uploaderFallback.title, "Standalone Song");

  const empty = deriveSongMetadata({});
  assert.equal(empty.title, "Unknown Title");
  assert.equal(empty.artist, "Unknown Artist");

  assert.equal(deriveYearHint({ release_year: 2025 }), undefined);
  assert.equal(deriveYearHint({ release_year: 2025, upload_date: "20120101" }), 2012);
  assert.equal(deriveYearHint({ upload_date: "20260101" }), undefined);
  assert.equal(deriveYearHint({ release_year: 2006 }), undefined);
});

test("local filename metadata derivation", () => {
  const split = deriveLocalMetadata("C:/music/Composer - My Track.mp3");
  assert.equal(split.artist, "Composer");
  assert.equal(split.title, "My Track");
  const single = deriveLocalMetadata("C:/music/Only Title.flac");
  assert.equal(single.artist, "Unknown Artist");
  assert.equal(single.title, "Only Title");
});

test("source classification validates single YouTube videos and local files", () => {
  const base = "C:/work";

  assert.deepEqual(classifySource("https://www.youtube.com/watch?v=WBC5M6T-7_4", base), {
    kind: "youtube",
    url: "https://www.youtube.com/watch?v=WBC5M6T-7_4",
  });
  assert.equal(classifySource("https://youtu.be/WBC5M6T-7_4", base).kind, "youtube");
  assert.equal(classifySource("https://m.youtube.com/shorts/WBC5M6T-7_4", base).kind, "youtube");
  assert.equal(classifySource("https://music.youtube.com/watch?v=WBC5M6T-7_4&list=RDAMVM123", base).kind, "youtube");
  assert.equal(classifySource("https://www.youtube.com/live/WBC5M6T-7_4", base).kind, "youtube");

  const playlist = "https://www.youtube.com/playlist?list=PL123";
  assert.throws(() => classifySource(playlist, base), /Only single YouTube video URLs/);
  assert.throws(() => classifySource("https://www.youtube.com/watch", base), /Only single YouTube video URLs/);
  assert.throws(() => classifySource("https://www.youtube.com/channel/UC123", base), /Only single YouTube video URLs/);
  assert.throws(() => classifySource("https://www.youtube.com/@someone", base), /Only single YouTube video URLs/);
  assert.throws(() => classifySource("https://www.youtube.com/results?search_query=test", base), /Only single YouTube video URLs/);
  assert.throws(() => classifySource("https://youtu.be/", base), /Only single YouTube video URLs/);
  assert.throws(() => classifySource("https://example.com/watch?v=abc", base), /Unsupported URL host/);
  assert.throws(() => classifySource("https://user:pass@www.youtube.com/watch?v=abc", base), /credentials/);
  assert.throws(() => classifySource("ftp://www.youtube.com/watch?v=abc", base), /http\(s\)/);

  const local = classifySource("audio/song.mp3", base);
  assert.equal(local.kind, "local");
  if (local.kind === "local") assert.equal(local.filePath, path.resolve(base, "audio/song.mp3"));
});

function makeSettings(overrides: Partial<ResolvedSettings> = {}): ResolvedSettings {
  return {
    difficulty: 7,
    mode: "osu",
    year: 2020,
    hitsounded: true,
    seed: 12345,
    creator: "Mapperatorinator",
    version: "Mapperatorinator 7.0★",
    descriptors: [],
    negativeDescriptors: [],
    cfgScale: 1,
    superTiming: false,
    thumbnail: true,
    outputDir: "C:/maps",
    tags: [],
    sources: {},
    warnings: [],
    profileName: null,
    ...overrides,
  };
}

test("Hydra quoting, paths and list formatting", () => {
  const forward = (p: string) => p.replace(/\\/g, "/");
  assert.equal(toHydraPath(path.join("maps", "audio.mp3")), forward(path.resolve(path.join("maps", "audio.mp3"))));
  assert.equal(toHydraPath(path.join("a b", "c.mp3")), forward(path.resolve(path.join("a b", "c.mp3"))));
  if (process.platform === "win32") {
    // Windows drive paths are normalized to forward slashes for Hydra.
    assert.equal(toHydraPath("C:\\maps\\audio.mp3"), "C:/maps/audio.mp3");
    assert.equal(toHydraPath("C:\\a b\\c.mp3"), "C:/a b/c.mp3");
  }
  assert.equal(hydraQuote('He said "hi"'), `'He said "hi"'`);
  assert.equal(hydraQuote("it's fine"), `"it's fine"`);
  assert.equal(hydraQuote(`it's "fine"`), `"it's \\"fine\\""`);
  assert.equal(hydraQuote("C:/maps/a b.mp3"), `'C:/maps/a b.mp3'`);
  assert.equal(hydraQuote("a \\ b"), `'a \\ b'`);
  // A trailing backslash cannot precede Hydra's closing quote; it is trimmed.
  assert.equal(hydraQuote("abc\\"), `'abc'`);

  const audioPath = path.join("jobs", "input", "audio file.mp3");
  const outputPath = path.join("jobs", "output");
  const backgroundPath = path.join("jobs", "input", "thumbnail.jpg");
  const built = buildHydraArgs({
    settings: makeSettings({
      descriptors: ["skillset/tech", "jumps/wide"],
      negativeDescriptors: ["skillset/streams"],
      cfgScale: 1.5,
      circleSize: 4.2,
      sliderMultiplier: 1.8,
      overallDifficulty: 8.5,
      approachRate: 9.5,
      hpDrainRate: 6,
      temperature: 0.9,
      topP: 0.95,
      superTiming: true,
      tags: ["my tag", "ai-generated"],
    }),
    audioPath,
    outputPath,
    title: 'Title "Quoted"',
    artist: "Artist",
    backgroundPath,
    previewTime: 30000,
    year: 2020,
  });

  const arg = (key: string) => built.args.find((a) => a.startsWith(`${key}=`));
  assert.equal(arg("audio_path"), `audio_path=${hydraQuote(toHydraPath(audioPath))}`);
  assert.equal(arg("output_path"), `output_path=${hydraQuote(toHydraPath(outputPath))}`);
  assert.equal(arg("gamemode"), "gamemode=0");
  assert.equal(arg("difficulty"), "difficulty=7");
  assert.equal(arg("year"), "year=2020");
  assert.equal(arg("hitsounded"), "hitsounded=true");
  assert.equal(arg("seed"), "seed=12345");
  assert.equal(arg("descriptors"), `descriptors=['skillset/tech', 'jumps/wide']`);
  assert.equal(arg("negative_descriptors"), `negative_descriptors=['skillset/streams']`);
  assert.equal(arg("cfg_scale"), "cfg_scale=1.5");
  assert.equal(arg("title"), `title='Title "Quoted"'`);
  assert.equal(arg("background"), `background=${hydraQuote(toHydraPath(backgroundPath))}`);
  assert.equal(arg("preview_time"), "preview_time=30000");
  assert.equal(arg("export_osz"), "export_osz=true");
  assert.equal(arg("circle_size"), "circle_size=4.2");
  assert.equal(arg("overall_difficulty"), "overall_difficulty=8.5");
  assert.equal(arg("approach_rate"), "approach_rate=9.5");
  assert.equal(arg("hp_drain_rate"), "hp_drain_rate=6");
  assert.equal(arg("super_timing"), "super_timing=true");
  assert.equal(arg("temperature"), "temperature=0.9");
  assert.equal(arg("top_p"), "top_p=0.95");
  assert.equal(arg("keycount"), undefined);
  assert.equal(arg("hold_note_ratio"), undefined);
  assert.equal(arg("scroll_speed_ratio"), undefined);
  assert.equal(arg("mapper_id"), undefined);

  const tagsValue = built.tags;
  assert.match(tagsValue, /^ai-generated mapperatorinator-v32/);
  assert.match(tagsValue, /target=7\.0 mode=osu seed=12345 year=2020/);
  assert.match(tagsValue, /descriptor=skillset\/tech descriptor=jumps\/wide/);
  assert.match(tagsValue, /avoid=skillset\/streams/);
  assert.match(tagsValue, /my_tag/);
  assert.equal(tagsValue.split(" ").filter((t) => t === "ai-generated").length, 1);
});

test("Hydra overrides are mode-specific and avoid undefined values", () => {
  const mania = buildHydraArgs({
    settings: makeSettings({
      mode: "mania",
      keycount: 7,
      holdNoteRatio: 0.35,
      scrollSpeedRatio: 0.5,
      circleSize: 4,
      descriptors: ["style/chordjack"],
      negativeDescriptors: ["style/longjack"],
      cfgScale: 1.5,
      mapperId: 12345,
    }),
    audioPath: "/tmp/a.mp3",
    outputPath: "/tmp/out",
    title: "T",
    artist: "A",
    year: 2023,
  });
  const arg = (key: string) => mania.args.find((a) => a.startsWith(`${key}=`));
  assert.equal(arg("gamemode"), "gamemode=3");
  assert.equal(arg("keycount"), "keycount=7");
  assert.equal(arg("hold_note_ratio"), "hold_note_ratio=0.35");
  assert.equal(arg("scroll_speed_ratio"), "scroll_speed_ratio=0.5");
  assert.equal(arg("mapper_id"), "mapper_id=12345");
  assert.equal(arg("negative_descriptors"), `negative_descriptors=['style/longjack']`);
  assert.equal(arg("circle_size"), undefined);
  assert.equal(arg("background"), undefined);
  assert.equal(arg("preview_time"), undefined);
  assert.equal(arg("start_time"), undefined);

  const taiko = buildHydraArgs({
    settings: makeSettings({ mode: "taiko", keycount: 4, holdNoteRatio: 0.2, scrollSpeedRatio: 0.3, sliderMultiplier: 1.4 }),
    audioPath: "/tmp/a.ogg",
    outputPath: "/tmp/out",
    title: "T",
    artist: "A",
    year: 2010,
  });
  const tArg = (key: string) => taiko.args.find((a) => a.startsWith(`${key}=`));
  assert.equal(tArg("gamemode"), "gamemode=1");
  assert.equal(tArg("keycount"), undefined);
  assert.equal(tArg("hold_note_ratio"), undefined);
  assert.equal(tArg("scroll_speed_ratio"), "scroll_speed_ratio=0.3");
  assert.equal(tArg("scroll_speed_ratio"), "scroll_speed_ratio=0.3");

  // Canonical trailing-space descriptor must survive list serialization intact.
  const trailing = buildHydraArgs({
    settings: makeSettings({ mode: "mania", keycount: 4, descriptors: ["style/LN mixed "] }),
    audioPath: "/tmp/a.mp3",
    outputPath: "/tmp/out",
    title: "T",
    artist: "A",
    year: 2023,
  });
  assert.ok(trailing.args.includes(`descriptors=['style/LN mixed ']`));
});

test("tag encoding keeps descriptor names readable and space-free", () => {
  assert.equal(encodeTagPart("skillset/tech"), "skillset/tech");
  assert.equal(encodeTagPart("expression/old-style revival"), "expression/old-style_revival");
  assert.equal(encodeTagPart("style/LN mixed "), "style/LN_mixed");
  const tags = buildBeatmapTags({
    settings: makeSettings({
      descriptors: ["jumps/back and forth"],
      negativeDescriptors: ["sliders/low sv"],
      tags: ["speed", "my custom tag"],
    }),
    year: 2017,
  });
  assert.match(tags, /descriptor=jumps\/back_and_forth/);
  assert.match(tags, /avoid=sliders\/low_sv/);
  assert.match(tags, /my_custom_tag/);
  assert.equal(tags.split(" ").includes("ai-generated"), true);
});
