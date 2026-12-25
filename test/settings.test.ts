import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadPluginConfig } from "../src/core/config";
import {
  deleteProfile,
  mergeStoredDefaults,
  readPreferencesFile,
  resetProfile,
  setProfileDefaults,
  summarizePreferences,
  unsetProfileDefaults,
  useProfile,
} from "../src/core/preferences";
import { resolveSettings } from "../src/core/settings";
import {
  normalizeProfileName,
  validateDefaults,
  validateGenerateRequest,
  validatePreferencesData,
} from "../src/core/validation";
import type { DefaultSettings, GenerateRequest, PluginConfig, PreferencesFile } from "../src/types";
import { writeJsonAtomic } from "../src/util/fs";

function tempDir(): string {
  return mkdtempSync(path.join(os.tmpdir(), "opencode-mapperatorinator-test-"));
}

function makeConfig(dataDir: string, overrides: Partial<PluginConfig> = {}): PluginConfig {
  return {
    dataDir,
    maxDurationMinutes: 15,
    installDefaults: {},
    installDefaultsErrors: [],
    optionIssues: [],
    ...overrides,
  };
}

function makePrefs(
  dataDir: string,
  profiles: Record<string, DefaultSettings> = {},
  activeProfile: string | null = null,
  rawOverride?: unknown,
) {
  const file = path.join(dataDir, "preferences.json");
  writeJsonAtomic(file, rawOverride ?? ({ version: 1, activeProfile, profiles } satisfies PreferencesFile));
  return readPreferencesFile(file);
}

function request(overrides: Partial<GenerateRequest> = {}): GenerateRequest {
  return {
    source: "https://www.youtube.com/watch?v=WBC5M6T-7_4",
    ...overrides,
  };
}

test("validateDefaults normalizes valid values and reports invalid fields", () => {
  const valid = validateDefaults({
    difficulty: 7.5,
    mode: "standard" as unknown as string,
    keycount: 7,
    year: 2019,
    creator: "  Someone  ",
    descriptors: [" skillset/tech ", "SKILLSET/TECH", "style/clean"],
    tags: ["my tag", "ai-generated", "my_tag"],
    circleSize: 4.2,
    cfgScale: 1.5,
    hitsounded: false,
  });
  assert.deepEqual(valid.errors, []);
  assert.equal(valid.value.mode, "osu");
  assert.equal(valid.value.creator, "Someone");
  assert.deepEqual(valid.value.descriptors, ["skillset/tech", "style/clean"]);
  assert.deepEqual(valid.value.tags, ["my_tag", "ai-generated"]);

  const invalid = validateDefaults({
    difficulty: 20,
    mode: "nonsense",
    year: 1999,
    creator: "",
    descriptors: ["skillset/tech", "not/real"],
    keys: 4,
    stars: 7,
    keycount: 4.5,
    circleSize: "5",
  });
  assert.ok(invalid.errors.some((e) => /difficulty must be between/.test(e)));
  assert.ok(invalid.errors.some((e) => /mode must be one of/.test(e)));
  assert.ok(invalid.errors.some((e) => /year must be between 2007 and 2024/.test(e)));
  assert.ok(invalid.errors.some((e) => /creator must not be empty/.test(e)));
  assert.ok(invalid.errors.some((e) => /Unknown descriptor "not\/real"/.test(e)));
  assert.ok(invalid.errors.some((e) => /Unknown setting "keys"/.test(e)));
  assert.ok(invalid.errors.some((e) => /Unknown setting "stars".*difficulty/.test(e)));
  assert.ok(invalid.errors.some((e) => /keycount must be an integer/.test(e)));
  assert.ok(invalid.errors.some((e) => /circleSize must be a finite number/.test(e)));
  // Valid fields survive partial validation; the unknown descriptor is not kept.
  assert.deepEqual(invalid.value.descriptors, ["skillset/tech"]);
  assert.equal(invalid.value.difficulty, undefined);
});

test("validateGenerateRequest enforces types, ranges and explicit empty lists", () => {
  const good = validateGenerateRequest({
    source: "  https://youtu.be/abcdefghijk  ",
    mode: "ctb",
    difficulty: 6.5,
    startTime: 1000,
    endTime: 2000,
    profile: "My_Mania",
    title: "  Title  ",
    descriptors: [],
    negativeDescriptors: [],
    tags: [],
  });
  assert.deepEqual(good.errors, []);
  assert.equal(good.value?.mode, "catch");
  assert.equal(good.value?.source, "https://youtu.be/abcdefghijk");
  assert.equal(good.value?.profile, "my_mania");
  assert.equal(good.value?.title, "Title");
  assert.deepEqual(good.value?.descriptors, []);
  assert.deepEqual(good.value?.negativeDescriptors, []);
  assert.deepEqual(good.value?.tags, []);

  const noSource = validateGenerateRequest({ difficulty: 7 });
  assert.ok(noSource.errors.some((e) => /source must be/.test(e)));

  const badRange = validateGenerateRequest({ source: "x", startTime: 5000, endTime: 1000 });
  assert.ok(badRange.errors.some((e) => /endTime must be greater than startTime/.test(e)));

  const unknownArg = validateGenerateRequest({ source: "x", stars: 7, weird: true });
  assert.ok(unknownArg.errors.some((e) => /Unknown generation argument "stars"/.test(e)));
  assert.ok(unknownArg.errors.some((e) => /Unknown generation argument "weird"/.test(e)));

  const badProfile = validateGenerateRequest({ source: "x", profile: "Bad Name!" });
  assert.ok(badProfile.errors.some((e) => /profile must be 'none'/.test(e)));

  assert.equal(normalizeProfileName("My_Profile-2"), "my_profile-2");
  assert.equal(normalizeProfileName("bad name"), null);
});

test("loadPluginConfig parses options and collects actionable issues", () => {
  const dir = tempDir();
  try {
    const config = loadPluginConfig(
      {
        dataDir: "./data",
        defaults: {
          creator: "InstallUser",
          difficulty: 5.5,
          descriptors: ["style/clean"],
          badField: 1,
        },
        maxDurationMinutes: 999,
        unknownOption: true,
        cookiesFile: "cookies.txt",
      },
      dir,
    );
    assert.equal(config.dataDir, path.resolve(dir, "data"));
    assert.equal(config.installDefaults.creator, "InstallUser");
    assert.equal(config.installDefaults.difficulty, 5.5);
    assert.deepEqual(config.installDefaults.descriptors, ["style/clean"]);
    assert.ok(config.installDefaultsErrors.some((e) => /Unknown setting "badField"/.test(e)));
    assert.ok(config.optionIssues.some((e) => /maxDurationMinutes must be a number between 1 and 120/.test(e)));
    assert.ok(config.optionIssues.some((e) => /Unknown plugin option "unknownOption"/.test(e)));
    assert.equal(config.maxDurationMinutes, 15);
    assert.equal(config.cookiesFile, path.resolve(dir, "cookies.txt"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("preferences profiles: save, validate, activate, unset, delete, reset", () => {
  const dir = tempDir();
  try {
    const prefsPath = path.join(dir, "preferences.json");
    const install: DefaultSettings = { mode: "osu" };

    const initial = readPreferencesFile(prefsPath);
    assert.equal(initial.exists, false);
    assert.deepEqual(initial.validation.profiles, {});

    const setDefault = setProfileDefaults(
      prefsPath,
      undefined,
      { creator: "Skoll", difficulty: 7, descriptors: ["skillset/jumps"], negativeDescriptors: ["skillset/streams"], cfgScale: 1.5 },
      install,
    );
    assert.equal(setDefault.profile, "default");
    assert.equal(setDefault.snapshot.validation.activeProfile, "default");
    assert.equal(setDefault.snapshot.validation.profiles.default.creator, "Skoll");
    assert.deepEqual(setDefault.snapshot.validation.profiles.default.descriptors, ["skillset/jumps"]);

    // Mania-only descriptor without mania mode must fail.
    assert.throws(
      () => setProfileDefaults(prefsPath, "mania", { descriptors: ["style/chordjack"] }, install),
      /not valid for osu!standard/,
    );

    const setMania = setProfileDefaults(
      prefsPath,
      "mania",
      { mode: "mania", keycount: 4, difficulty: 5, holdNoteRatio: 0.3, descriptors: ["style/chordjack"] },
      install,
    );
    assert.equal(setMania.snapshot.validation.activeProfile, "default");
    assert.deepEqual(Object.keys(setMania.snapshot.validation.profiles).sort(), ["default", "mania"]);

    assert.throws(() => setProfileDefaults(prefsPath, "Bad Name", { creator: "x" }, install), /Invalid profile name/);
    assert.throws(() => setProfileDefaults(prefsPath, "default", {}, install), /No default values/);
    assert.throws(() => setProfileDefaults(prefsPath, "default", { difficulty: 99 }, install), /Invalid profile values/);
    // Conflicting descriptors are rejected when saving, including across old and new values.
    assert.throws(
      () => setProfileDefaults(prefsPath, "default", { negativeDescriptors: ["skillset/jumps"] }, install),
      /Profile values conflict: "skillset\/jumps" is both requested and avoided/,
    );
    assert.throws(
      () => setProfileDefaults(prefsPath, "default", { descriptors: ["sliders/low sv", "sliders/high sv"] }, install),
      /Profile values conflict: Cannot request both low SV and high SV/,
    );
    // The failed saves must not have modified the profile.
    assert.deepEqual(readPreferencesFile(prefsPath).validation.profiles.default.descriptors, ["skillset/jumps"]);
    assert.equal(readPreferencesFile(prefsPath).validation.profiles.default.negativeDescriptors?.includes("skillset/jumps"), false);

    const used = useProfile(prefsPath, "mania");
    assert.equal(used.snapshot.validation.activeProfile, "mania");
    assert.throws(() => useProfile(prefsPath, "missing"), /does not exist/);

    const unset = unsetProfileDefaults(prefsPath, "default", ["cfgScale", "temperature"]);
    assert.match(unset.message, /Removed 1 default/);
    assert.match(unset.message, /Not set: temperature/);
    assert.equal(unset.snapshot.validation.profiles.default.cfgScale, undefined);
    assert.equal(unset.snapshot.validation.profiles.default.creator, "Skoll");
    assert.throws(() => unsetProfileDefaults(prefsPath, "default", ["bogusKey"]), /Unknown default key/);
    assert.throws(() => unsetProfileDefaults(prefsPath, "default", []), /non-empty array/);

    const reset = resetProfile(prefsPath, "default");
    assert.deepEqual(reset.snapshot.validation.profiles.default, {});
    assert.equal(reset.snapshot.validation.activeProfile, "mania");

    const deleted = deleteProfile(prefsPath, "mania");
    assert.equal(deleted.snapshot.validation.activeProfile, "default");
    assert.equal(deleted.snapshot.validation.profiles.mania, undefined);
    assert.throws(() => deleteProfile(prefsPath, "mania"), /does not exist/);

    // Persistence round-trip.
    const reread = readPreferencesFile(prefsPath);
    assert.deepEqual(reread.validation.profiles, { default: {} });
    assert.equal(reread.validation.activeProfile, "default");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("preferences files fail safely when malformed or invalid", () => {
  const dir = tempDir();
  try {
    const prefsPath = path.join(dir, "preferences.json");
    writeFileSync(prefsPath, "{ not valid json", "utf8");
    assert.throws(() => readPreferencesFile(prefsPath), /not valid JSON/);

    writeJsonAtomic(prefsPath, {
      version: 1,
      activeProfile: "default",
      profiles: { default: { creator: "Ok", difficulty: "seven", badKey: 1 }, broken: { mode: "nope" } },
    });
    const snapshot = readPreferencesFile(prefsPath);
    assert.ok(snapshot.validation.diagnostics.length >= 3);
    // Tool mutations refuse to overwrite a hand-edited invalid file.
    assert.throws(() => useProfile(prefsPath, "default"), /validation problems and was not modified/);
    assert.equal(snapshot.validation.profiles.default.creator, "Ok");

    const summary = summarizePreferences(
      prefsPath,
      snapshot,
      { mode: "osu" },
      [],
      [],
      "none",
    );
    assert.equal(summary.effectiveProfile, null);

    // validatePreferencesData handles structurally wrong files without throwing.
    const wrongShape = validatePreferencesData({ version: 2, activeProfile: 4, profiles: [] });
    assert.ok(wrongShape.diagnostics.some((d) => /Unsupported preferences version/.test(d.message)));
    assert.ok(wrongShape.diagnostics.some((d) => /activeProfile/.test(d.message)));
    assert.ok(wrongShape.diagnostics.some((d) => /profiles must be an object/.test(d.message)));
    assert.deepEqual(mergeStoredDefaults({ year: 2010, creator: "A" }, { creator: "B" }), { year: 2010, creator: "B" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("settings precedence: request > style-suggested > profile > install defaults > built-in", () => {
  const dir = tempDir();
  try {
    const config = makeConfig(dir, {
      installDefaults: {
        creator: "InstallCreator",
        difficulty: 5.5,
        year: 2020,
        hitsounded: false,
        descriptors: ["style/clean"],
        cfgScale: 1.2,
        circleSize: 4.5,
        outputDir: "install-maps",
      },
    });
    const prefs = makePrefs(dir, {
      default: {
        creator: "ProfileCreator",
        year: 2018,
        descriptors: ["skillset/jumps"],
        negativeDescriptors: ["skillset/streams"],
        cfgScale: 1.8,
        circleSize: 4.0,
      },
    }, "default");

    const resolved = resolveSettings({
      request: request({ difficulty: 7, style: "tech map" }),
      config,
      prefs,
      locationDir: dir,
    });
    const s = resolved.settings;
    assert.equal(s.difficulty, 7);
    assert.equal(s.sources.difficulty, "request");
    assert.equal(s.mode, "osu");
    assert.equal(s.creator, "ProfileCreator");
    assert.equal(s.sources.creator, "profile");
    assert.equal(s.year, 2018);
    assert.equal(s.sources.year, "profile");
    assert.equal(s.hitsounded, false);
    assert.equal(s.sources.hitsounded, "install-defaults");
    assert.equal(s.cfgScale, 1.8);
    assert.equal(s.sources.cfgScale, "profile");
    assert.equal(s.circleSize, 4.0);
    assert.equal(s.sources.circleSize, "profile");
    // Style positive replaces profile positive; profile negative persists.
    assert.deepEqual(s.descriptors, ["skillset/tech"]);
    assert.equal(s.sources.descriptors, "style");
    assert.deepEqual(s.negativeDescriptors, ["skillset/streams"]);
    assert.equal(s.sources.negativeDescriptors, "profile");
    assert.equal(s.outputDir, path.resolve(dir, "install-maps"));
    assert.equal(s.profileName, "default");
    // Seed is generated once and recorded as auto.
    assert.equal(s.sources.seed, "auto");
    assert.ok(Number.isInteger(s.seed));
    assert.equal(s.version, "Mapperatorinator 7.0★");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("settings: explicit request fields override style-suggested controls and defaults", () => {
  const dir = tempDir();
  try {
    const config = makeConfig(dir);
    writeJsonAtomic(path.join(dir, "preferences.json"), {
      version: 1,
      activeProfile: "default",
      profiles: { default: { difficulty: 6, hitsounded: false, year: 2019 } },
    });
    const goodPrefs = readPreferencesFile(path.join(dir, "preferences.json"));

    const inheritedDifficulty = resolveSettings({ request: request(), config, prefs: goodPrefs, locationDir: dir });
    assert.equal(inheritedDifficulty.settings.difficulty, 6);
    assert.equal(inheritedDifficulty.settings.sources.difficulty, "profile");

    const styleControls = resolveSettings({
      request: request({ style: "with hitsounds, old-school" }),
      config,
      prefs: goodPrefs,
      locationDir: dir,
    });
    assert.equal(styleControls.settings.hitsounded, true);
    assert.equal(styleControls.settings.sources.hitsounded, "style");
    assert.equal(styleControls.settings.year, 2012);
    assert.equal(styleControls.settings.sources.year, "style");
    assert.deepEqual(styleControls.settings.descriptors, ["expression/old-style revival"]);

    const explicitWins = resolveSettings({
      request: request({ difficulty: 7, style: "with hitsounds, old-school", hitsounded: false, year: 2008 }),
      config,
      prefs: goodPrefs,
      locationDir: dir,
    });
    assert.equal(explicitWins.settings.difficulty, 7);
    assert.equal(explicitWins.settings.hitsounded, false);
    assert.equal(explicitWins.settings.sources.hitsounded, "request");
    assert.equal(explicitWins.settings.year, 2008);
    assert.equal(explicitWins.settings.sources.year, "request");
    assert.equal(explicitWins.settings.sources.difficulty, "request");
    assert.equal(explicitWins.settings.version, "Mapperatorinator 7.0★");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("settings: empty explicit arrays clear inherited style, requests can select profile or none", () => {
  const dir = tempDir();
  try {
    const config = makeConfig(dir, { installDefaults: { difficulty: 5, creator: "Install", descriptors: ["style/clean"] } });
    const prefs = makePrefs(dir, {
      default: { descriptors: ["skillset/jumps"], negativeDescriptors: ["skillset/streams"], creator: "Profile" },
      practice: { difficulty: 6, hitsounded: false },
    }, "default");

    const cleared = resolveSettings({
      request: request({ descriptors: [], negativeDescriptors: [] }),
      config,
      prefs,
      locationDir: dir,
    });
    assert.deepEqual(cleared.settings.descriptors, []);
    assert.deepEqual(cleared.settings.negativeDescriptors, []);
    assert.equal(cleared.settings.sources.descriptors, "request");
    assert.equal(cleared.settings.creator, "Profile");

    const named = resolveSettings({
      request: request({ profile: "practice" }),
      config,
      prefs,
      locationDir: dir,
    });
    assert.equal(named.profileName, "practice");
    assert.equal(named.settings.difficulty, 6);
    assert.equal(named.settings.hitsounded, false);
    // Practice profile has no creator/descriptors, so install defaults show through.
    assert.equal(named.settings.creator, "Install");
    assert.equal(named.settings.sources.creator, "install-defaults");
    assert.deepEqual(named.settings.descriptors, ["style/clean"]);
    assert.equal(named.settings.sources.descriptors, "install-defaults");
    assert.deepEqual(named.settings.negativeDescriptors, []);

    const none = resolveSettings({
      request: request({ profile: "none", difficulty: 7 }),
      config,
      prefs,
      locationDir: dir,
    });
    assert.equal(none.profileName, null);
    assert.equal(none.settings.creator, "Install");
    assert.deepEqual(none.settings.descriptors, ["style/clean"]);
    assert.equal(none.settings.sources.descriptors, "install-defaults");

    assert.throws(
      () => resolveSettings({ request: request({ profile: "missing" }), config, prefs, locationDir: dir }),
      /Profile "missing" does not exist.*Available profiles: default, practice/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("settings: style gating with explicit arrays, negatives and automatic cfgScale", () => {
  const dir = tempDir();
  try {
    const config = makeConfig(dir);
    const prefs = makePrefs(dir, {
      default: { difficulty: 6, descriptors: ["skillset/jumps"] },
    }, "default");

    const plain = resolveSettings({
      request: request({ style: "tech map" }),
      config,
      prefs,
      locationDir: dir,
    });
    assert.deepEqual(plain.settings.descriptors, ["skillset/tech"]);
    assert.deepEqual(plain.settings.negativeDescriptors, []);
    assert.equal(plain.settings.cfgScale, 1.5);
    assert.equal(plain.settings.sources.cfgScale, "auto");
    assert.equal(plain.style?.modeInferred, false);

    const negativeOnly = resolveSettings({
      request: request({ style: "no streams" }),
      config,
      prefs,
      locationDir: dir,
    });
    // Negative-only style leaves the profile's positive style in place.
    assert.deepEqual(negativeOnly.settings.descriptors, ["skillset/jumps"]);
    assert.equal(negativeOnly.settings.sources.descriptors, "profile");
    assert.deepEqual(negativeOnly.settings.negativeDescriptors, ["skillset/streams"]);
    assert.equal(negativeOnly.settings.sources.negativeDescriptors, "style");
    assert.equal(negativeOnly.settings.cfgScale, 1.5);

    const explicitAndStyle = resolveSettings({
      request: request({ style: "clean", descriptors: ["skillset/tech"] }),
      config,
      prefs,
      locationDir: dir,
    });
    assert.deepEqual(explicitAndStyle.settings.descriptors, ["skillset/tech", "style/clean"]);
    assert.equal(explicitAndStyle.settings.sources.descriptors, "request");

    const lowCfg = resolveSettings({
      request: request({ style: "tech map, no streams", cfgScale: 1.0 }),
      config,
      prefs,
      locationDir: dir,
    });
    assert.equal(lowCfg.settings.cfgScale, 1.0);
    assert.equal(lowCfg.settings.sources.cfgScale, "request");
    assert.ok(lowCfg.warnings.some((w) => /only steer generation when cfgScale is greater than 1/.test(w)));

    const plainNoSteering = resolveSettings({
      request: request({ difficulty: 7, descriptors: [] }),
      config,
      prefs: makePrefs(dir, {}, null),
      locationDir: dir,
    });
    assert.equal(plainNoSteering.settings.cfgScale, 1.0);
    assert.equal(plainNoSteering.settings.sources.cfgScale, "built-in");

    const mapperOnly = resolveSettings({
      request: request({ descriptors: [], mapperId: 12345 }),
      config,
      prefs,
      locationDir: dir,
    });
    assert.equal(mapperOnly.settings.cfgScale, 1.5);
    assert.equal(mapperOnly.settings.sources.cfgScale, "auto");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("settings: mode-specific validation and defaults cleanup", () => {
  const dir = tempDir();
  try {
    const config = makeConfig(dir, {
      installDefaults: {
        difficulty: 5,
        creator: "Install",
        circleSize: 4.2,
        keycount: 7,
        holdNoteRatio: 0.2,
      },
    });
    writeJsonAtomic(path.join(dir, "preferences.json"), {
      version: 1,
      activeProfile: "default",
      profiles: {
        default: {
          mode: "osu",
          descriptors: ["skillset/jumps"],
          negativeDescriptors: ["skillset/streams"],
          circleSize: 4.0,
        },
      },
    });
    const prefsOsu = readPreferencesFile(path.join(dir, "preferences.json"));

    const mania = resolveSettings({
      request: request({ mode: "mania", difficulty: 7, keycount: 7, holdNoteRatio: 0.35, scrollSpeedRatio: 0.4 }),
      config,
      prefs: prefsOsu,
      locationDir: dir,
    });
    assert.equal(mania.settings.mode, "mania");
    assert.equal(mania.settings.sources.mode, "request");
    assert.equal(mania.settings.keycount, 7);
    assert.equal(mania.settings.holdNoteRatio, 0.35);
    assert.equal(mania.settings.scrollSpeedRatio, 0.4);
    assert.equal(mania.settings.circleSize, undefined);
    // Mode-incompatible profile descriptors are dropped with warnings; universal avoided descriptors remain.
    assert.deepEqual(mania.settings.descriptors, []);
    assert.deepEqual(mania.settings.negativeDescriptors, ["skillset/streams"]);
    assert.equal(mania.settings.sources.negativeDescriptors, "profile");
    assert.ok(mania.warnings.some((w) => /Ignored default circleSize/.test(w)));
    assert.ok(mania.warnings.some((w) => /Ignored default descriptor "skillset\/jumps"/.test(w)));
    assert.ok(!mania.warnings.some((w) => /Ignored avoided descriptor/.test(w)));
    // Creator inherited, difficulty explicit; keycount request bypasses install default 7 via explicit 7.
    assert.equal(mania.settings.creator, "Install");

    // Mania with only defaults: install keycount 7 and hold ratio apply; CS is dropped.
    const maniaDefaults = resolveSettings({
      request: request({ mode: "mania" }),
      config,
      prefs: makePrefs(dir, {}, null),
      locationDir: dir,
    });
    assert.equal(maniaDefaults.settings.keycount, 7);
    assert.equal(maniaDefaults.settings.holdNoteRatio, 0.2);
    assert.equal(maniaDefaults.settings.circleSize, undefined);
    assert.ok(maniaDefaults.warnings.some((w) => /Ignored default circleSize/.test(w)));

    // Explicit invalid mode-specific fields fail.
    assert.throws(
      () => resolveSettings({ request: request({ mode: "mania", difficulty: 7, circleSize: 4 }), config, prefs: osuPrefsFresh(dir), locationDir: dir }),
      /circleSize is not used for osu!mania/,
    );
    assert.throws(
      () => resolveSettings({ request: request({ difficulty: 7, keycount: 7 }), config, prefs: osuPrefsFresh(dir), locationDir: dir }),
      /keycount only applies to osu!mania/,
    );
    assert.throws(
      () => resolveSettings({ request: request({ difficulty: 7, holdNoteRatio: 0.3 }), config, prefs: osuPrefsFresh(dir), locationDir: dir }),
      /holdNoteRatio only applies to osu!mania/,
    );
    assert.throws(
      () => resolveSettings({ request: request({ difficulty: 7, scrollSpeedRatio: 0.3 }), config, prefs: osuPrefsFresh(dir), locationDir: dir }),
      /scrollSpeedRatio only applies to osu!taiko and osu!mania/,
    );
    // Explicit mode-incompatible descriptor fails.
    assert.throws(
      () => resolveSettings({
        request: request({ mode: "osu", difficulty: 7, descriptors: ["style/chordjack"] }),
        config,
        prefs: osuPrefsFresh(dir),
        locationDir: dir,
      }),
      /not available for osu!standard/,
    );
    // Raw style that conflicts with an explicit mode fails.
    assert.throws(
      () => resolveSettings({ request: request({ mode: "osu", difficulty: 7, style: "chordjack map" }), config, prefs: osuPrefsFresh(dir), locationDir: dir }),
      /Style request could not be applied/,
    );

    // Taiko + scroll ratio valid; standard drops a profile's scroll ratio with a warning.
    const taiko = resolveSettings({
      request: request({ mode: "taiko", difficulty: 6, scrollSpeedRatio: 0.5 }),
      config,
      prefs: osuPrefsFresh(dir),
      locationDir: dir,
    });
    assert.equal(taiko.settings.scrollSpeedRatio, 0.5);
    assert.equal(taiko.settings.keycount, undefined);

    writeJsonAtomic(path.join(dir, "preferences.json"), {
      version: 1,
      activeProfile: "default",
      profiles: { default: { mode: "taiko", scrollSpeedRatio: 0.5, difficulty: 6 } },
    });
    const standardFromTaiko = resolveSettings({
      request: request({ mode: "osu" }),
      config,
      prefs: readPreferencesFile(path.join(dir, "preferences.json")),
      locationDir: dir,
    });
    assert.equal(standardFromTaiko.settings.scrollSpeedRatio, undefined);
    assert.ok(standardFromTaiko.warnings.some((w) => /Ignored default scrollSpeedRatio/.test(w)));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function osuPrefsFresh(dir: string) {
  const file = path.join(dir, "preferences-fresh.json");
  writeJsonAtomic(file, { version: 1, activeProfile: null, profiles: {} });
  return readPreferencesFile(file);
}

test("settings: mode inference, profile default mode, and conflicts", () => {
  const dir = tempDir();
  try {
    const config = makeConfig(dir);

    const inferred = resolveSettings({
      request: request({ difficulty: 5, style: "chordjack map" }),
      config,
      prefs: osuPrefsFresh(dir),
      locationDir: dir,
    });
    assert.equal(inferred.settings.mode, "mania");
    assert.equal(inferred.settings.sources.mode, "style");
    assert.equal(inferred.settings.keycount, 4);
    assert.deepEqual(inferred.settings.descriptors, ["style/chordjack"]);

    // A mania profile supplies the default mode for generic style terms like "jump".
    const maniaPrefs = makePrefs(dir, {
      default: { mode: "mania", keycount: 7, difficulty: 5, descriptors: ["style/chordjack"] },
    }, "default");
    const fromProfile = resolveSettings({
      request: request({ mode: "mania", style: "jump map" }),
      config,
      prefs: maniaPrefs,
      locationDir: dir,
    });
    assert.equal(fromProfile.settings.keycount, 7);
    assert.deepEqual(fromProfile.settings.descriptors, ["style/jumpstream"]);

    // Without explicit mode in the request, the profile's mode is the defaultMode for style resolution.
    writeJsonAtomic(path.join(dir, "preferences.json"), {
      version: 1,
      activeProfile: "default",
      profiles: { default: { mode: "taiko", difficulty: 5 } },
    });
    const taikoDefault = resolveSettings({
      request: request({ style: "tech map" }),
      config,
      prefs: readPreferencesFile(path.join(dir, "preferences.json")),
      locationDir: dir,
    });
    assert.equal(taikoDefault.settings.mode, "taiko");
    assert.equal(taikoDefault.settings.sources.mode, "profile");
    assert.deepEqual(taikoDefault.settings.descriptors, ["skillset/tech", "tech/complex snap"]);

    // Explicit descriptor conflicts are rejected.
    assert.throws(
      () => resolveSettings({ request: request({ difficulty: 7, descriptors: ["sliders/low sv", "sliders/high sv"] }), config, prefs: osuPrefsFresh(dir), locationDir: dir }),
      /low SV and high SV/,
    );
    assert.throws(
      () => resolveSettings({ request: request({ difficulty: 7, descriptors: ["skillset/tech"], negativeDescriptors: ["skillset/tech"] }), config, prefs: osuPrefsFresh(dir), locationDir: dir }),
      /both requested and avoided/,
    );
    // A profile's negative style plus an explicit speed descriptor conflicts via implication.
    const parentPrefs = makePrefs(dir, {
      default: { difficulty: 7, negativeDescriptors: ["skillset/streams"] },
    }, "default");
    assert.throws(
      () => resolveSettings({ request: request({ descriptors: ["streams/speed"] }), config, prefs: parentPrefs, locationDir: dir }),
      /is a kind of "skillset\/streams"/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("settings: missing difficulty, invalid install defaults and invalid active profile", () => {
  const dir = tempDir();
  try {
    const config = makeConfig(dir);
    assert.throws(
      () => resolveSettings({ request: request(), config, prefs: osuPrefsFresh(dir), locationDir: dir }),
      /Missing target difficulty/,
    );

    const brokenConfig = makeConfig(dir, {
      installDefaults: { creator: "Okay" },
      installDefaultsErrors: ["difficulty must be a finite number."],
    });
    assert.throws(
      () => resolveSettings({ request: request({ difficulty: 7 }), config: brokenConfig, prefs: osuPrefsFresh(dir), locationDir: dir }),
      /Invalid defaults in OpenCode plugin options/,
    );

    writeJsonAtomic(path.join(dir, "preferences.json"), {
      version: 1,
      activeProfile: "active",
      profiles: { active: { difficulty: 7, creator: "X", mystery: 1 }, inactive: { creator: "Y", alsoBad: true } },
    });
    const brokenPrefs = readPreferencesFile(path.join(dir, "preferences.json"));
    assert.throws(
      () => resolveSettings({ request: request(), config, prefs: brokenPrefs, locationDir: dir }),
      /Active preferences profile has validation problems/,
    );

    writeJsonAtomic(path.join(dir, "preferences.json"), {
      version: 1,
      activeProfile: "clean",
      profiles: { clean: { difficulty: 7 }, inactive: { difficulty: "bad" } },
    });
    const mostlyGood = readPreferencesFile(path.join(dir, "preferences.json"));
    const result = resolveSettings({ request: request(), config, prefs: mostlyGood, locationDir: dir });
    assert.equal(result.settings.difficulty, 7);
    assert.ok(result.warnings.some((w) => /Inactive preferences profile "inactive"/.test(w)));

    assert.throws(
      () => resolveSettings({ request: request({ difficulty: 7, style: "fast tech map" }), config, prefs: osuPrefsFresh(dir), locationDir: dir }),
      /Unresolved style term\(s\): fast/,
    );
    assert.throws(
      () => resolveSettings({ request: request({ difficulty: 7, style: "stamina map" }), config, prefs: osuPrefsFresh(dir), locationDir: dir }),
      /more than one fitting interpretation/,
    );

    // Explicitly selecting a broken profile fails even when it is not the active profile.
    writeJsonAtomic(path.join(dir, "preferences.json"), {
      version: 1,
      activeProfile: null,
      profiles: { broken: { difficulty: 6, mystery: 1 }, good: { difficulty: 6 } },
    });
    const explicitlyBroken = readPreferencesFile(path.join(dir, "preferences.json"));
    assert.throws(
      () => resolveSettings({ request: request({ profile: "broken" }), config, prefs: explicitlyBroken, locationDir: dir }),
      /Selected profile "broken" has validation problems/,
    );
    assert.equal(
      resolveSettings({ request: request({ profile: "good" }), config, prefs: explicitlyBroken, locationDir: dir }).settings.difficulty,
      6,
    );

    // A dangling activeProfile is treated as no saved profile with a warning; explicit profile="none" needs no warning.
    writeJsonAtomic(path.join(dir, "preferences.json"), {
      version: 1,
      activeProfile: "ghost",
      profiles: { other: { difficulty: 6 } },
    });
    const dangling = readPreferencesFile(path.join(dir, "preferences.json"));
    const danglingResult = resolveSettings({ request: request({ difficulty: 7 }), config, prefs: dangling, locationDir: dir });
    assert.equal(danglingResult.profileName, null);
    assert.ok(danglingResult.warnings.some((w) => /activeProfile "ghost" does not exist/.test(w)));
    const noneResult = resolveSettings({ request: request({ difficulty: 7, profile: "none" }), config, prefs: dangling, locationDir: dir });
    assert.equal(noneResult.profileName, null);
    assert.ok(!noneResult.warnings.some((w) => /activeProfile "ghost"/.test(w)));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
