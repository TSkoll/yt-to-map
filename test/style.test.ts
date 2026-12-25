import test from "node:test";
import assert from "node:assert/strict";
import {
  catalogForMode,
  descriptorCapability,
  getCatalog,
  getDescriptor,
  normalizeLooseMode,
  validateExplicitDescriptors,
} from "../src/core/catalog";
import {
  buildCatalogView,
  collectMappingViolations,
  describeStyle,
  getAutoInferableNames,
  normalizeStyleQuery,
  resolveStyleForGeneration,
} from "../src/core/style";

const names = (result: ReturnType<typeof describeStyle>) => result.descriptors.map((d) => d.name);
const negativeNames = (result: ReturnType<typeof describeStyle>) => result.negativeDescriptors.map((d) => d.name);

test("descriptor catalog matches the pinned V32 vocabulary", () => {
  const catalog = getCatalog();
  assert.equal(catalog.length, 122);
  assert.equal(new Set(catalog.map((t) => t.name)).size, 122);
  assert.equal(getDescriptor("style/LN mixed")?.name, "style/LN mixed ");
  assert.equal(getDescriptor("SKILLSET/TECH")?.name, "skillset/tech");
  assert.equal(getDescriptor("skillset/tech")?.modes.length, 4);
  assert.deepEqual(getDescriptor("style/chordjack")?.modes, ["mania"]);
  assert.deepEqual(getDescriptor("style/clean")?.modes, ["osu"]);
  assert.equal(getDescriptor("not-a-real-tag"), undefined);
  assert.equal(catalogForMode("osu").length, 79);
  assert.equal(catalogForMode("mania").length, 59);
  assert.equal(catalogForMode("taiko").length, 51);
  assert.equal(catalogForMode("catch").length, 47);
});

test("style lexicon only emits real, mode-valid descriptors", () => {
  assert.deepEqual(collectMappingViolations(), []);
  const auto = getAutoInferableNames();
  assert.ok(auto.length > 70);
  for (const name of auto) {
    const info = getDescriptor(name);
    assert.ok(info, `auto descriptor ${name} should exist`);
  }
  assert.equal(descriptorCapability("tech/slider tech"), "gameplay-style");
  assert.equal(descriptorCapability("meta/collab"), "not-generated");
  assert.equal(descriptorCapability("meta/swing"), "song-or-context");
  const maniaCatalog = buildCatalogView("mania");
  assert.ok(maniaCatalog.some((entry) => entry.name === "style/chordjack" && entry.autoInferable));
  assert.ok(maniaCatalog.some((entry) => entry.name === "gimmick/storyboard" && entry.capability === "not-generated"));
});

test("normalization and loose mode aliases", () => {
  assert.equal(normalizeStyleQuery("  Old–School  TECH-map!! "), "old school tech map!!");
  assert.equal(normalizeLooseMode("osu!"), "osu");
  assert.equal(normalizeLooseMode("ctb"), "catch");
  assert.equal(normalizeLooseMode("standard"), "osu");
  assert.equal(normalizeLooseMode("mania"), "mania");
  assert.equal(normalizeLooseMode("nope"), undefined);
});

test("core style phrases resolve to exact descriptors", () => {
  const tech = describeStyle("tech map");
  assert.equal(tech.mode, "osu");
  assert.deepEqual(names(tech), ["skillset/tech"]);
  assert.deepEqual(tech.unresolved, []);

  const jump = describeStyle("jump map");
  assert.deepEqual(names(jump), ["skillset/jumps"]);

  const wide = describeStyle("wide jumps");
  assert.deepEqual(names(wide), ["skillset/jumps", "jumps/wide"]);

  const combo = describeStyle("tech map with wide jumps and no streams");
  assert.deepEqual(names(combo), ["skillset/tech", "skillset/jumps", "jumps/wide"]);
  assert.deepEqual(negativeNames(combo), ["skillset/streams"]);
  assert.deepEqual(combo.unresolved, []);
  assert.deepEqual(combo.unsupported, []);
});

test("detailed osu! terms expand their parent skill descriptor", () => {
  assert.deepEqual(names(describeStyle("slider tech")), ["skillset/tech", "tech/slider tech"]);
  assert.deepEqual(names(describeStyle("aim control")), ["skillset/tech", "tech/aim control"]);
  assert.deepEqual(names(describeStyle("finger control")), ["skillset/tech", "tech/finger control"]);
  assert.deepEqual(names(describeStyle("flow aim")), ["skillset/streams", "streams/flow aim"]);
  assert.deepEqual(names(describeStyle("spaced streams")), ["skillset/streams", "streams/spaced streams"]);
  assert.deepEqual(names(describeStyle("jump stamina")), ["skillset/jumps", "jumps/stamina"]);
  assert.deepEqual(names(describeStyle("overlap reading")), ["skillset/reading", "reading/overlaps"]);
  assert.deepEqual(names(describeStyle("complex slider shapes")), ["sliders/complex slidershapes"]);
  assert.deepEqual(names(describeStyle("clean symmetrical grid snap")), [
    "style/clean",
    "style/symmetrical",
    "style/grid snap",
  ]);
});

test("mode inference, mode hints and mode-specific meanings", () => {
  assert.equal(describeStyle("chordjack map").mode, "mania");
  assert.equal(describeStyle("chordjack map").modeInferred, true);
  assert.deepEqual(names(describeStyle("chordjack map")), ["style/chordjack"]);

  assert.equal(describeStyle("jumpstream map").mode, "mania");
  assert.deepEqual(names(describeStyle("jumpstream map")), ["style/jumpstream"]);

  const maniaJump = describeStyle("jump map", { mode: "mania" });
  assert.deepEqual(names(maniaJump), ["style/jumpstream"]);

  const catchJump = describeStyle("jump map", { mode: "catch" });
  assert.deepEqual(names(catchJump), ["tech/jump"]);

  const taikoJump = describeStyle("jump map", { mode: "taiko" });
  assert.deepEqual(names(taikoJump), []);
  assert.equal(taikoJump.unsupported[0].term, "jumps");

  // Mode words in the phrase act as hints unless an explicit mode is passed.
  const hintedTaiko = describeStyle("taiko tech map");
  assert.equal(hintedTaiko.mode, "taiko");
  assert.equal(hintedTaiko.modeInferred, true);
  assert.deepEqual(names(hintedTaiko), ["skillset/tech", "tech/complex snap"]);

  const hintedVocal = describeStyle("taiko vocal map");
  assert.deepEqual(names(hintedVocal), ["style/vocal"]);

  // Without a mode word, taiko-only terms are reported as needing taiko rather than silently switching mode.
  const bareVocal = describeStyle("vocal map");
  assert.equal(bareVocal.mode, "osu");
  assert.equal(bareVocal.unsupported[0].term, "vocal");

  assert.deepEqual(names(describeStyle("catch flow map")), ["tech/flow"]);
  assert.deepEqual(names(describeStyle("flow aim")), ["skillset/streams", "streams/flow aim"]);

  assert.deepEqual(names(describeStyle("LN map")), ["style/LN mixed "]);
  assert.deepEqual(names(describeStyle("dense LN map")), ["style/LN density"]);
  assert.deepEqual(names(describeStyle("N+1")), ["style/N+1"]);
  assert.deepEqual(names(describeStyle("rice map")), ["style/mixed rice"]);
  assert.deepEqual(names(describeStyle("technical hybrid")), ["skillset/tech", "tech/technical hybrid"]);

  assert.deepEqual(names(describeStyle("no hyperdashes")), ["gimmick/no hyperdashes"]);
  assert.equal(describeStyle("no hyperdashes").mode, "catch");
  assert.deepEqual(names(describeStyle("hyperwalks")), ["tech/hyperwalks"]);
  assert.deepEqual(names(describeStyle("wiggles")), ["tech/wiggles"]);
});

test("negation creates negative descriptors and controls", () => {
  const neg = describeStyle("no streams or jumps");
  assert.deepEqual(names(neg), []);
  assert.deepEqual(negativeNames(neg), ["skillset/streams", "skillset/jumps"]);

  const both = describeStyle("avoid streams and jumps, clean tech");
  assert.deepEqual(names(both), ["style/clean", "skillset/tech"]);
  assert.deepEqual(negativeNames(both), ["skillset/streams", "skillset/jumps"]);

  const fewer = describeStyle("clean map with less streams");
  assert.deepEqual(names(fewer), ["style/clean"]);
  assert.deepEqual(negativeNames(fewer), ["skillset/streams"]);
  assert.deepEqual(fewer.unresolved, []);

  const hitsoundsOff = describeStyle("no hitsounds");
  assert.deepEqual(hitsoundsOff.suggestedControls, { hitsounded: false });
  assert.deepEqual(names(hitsoundsOff), []);

  const hitsoundsOn = describeStyle("with hitsounds and variable bpm");
  assert.deepEqual(hitsoundsOn.suggestedControls, { hitsounded: true, superTiming: true });

  // "no hyperdashes" is itself a positive catch descriptor, not a negation.
  const noHd = describeStyle("no hyperdashes");
  assert.deepEqual(names(noHd), ["gimmick/no hyperdashes"]);
  assert.deepEqual(negativeNames(noHd), []);
});

test("ambiguous style requests are surfaced instead of guessed", () => {
  const stamina = describeStyle("stamina map");
  assert.equal(stamina.ambiguous[0].term, "stamina");
  assert.equal(stamina.ambiguous[0].candidates.length, 2);

  // A known mode resolves descriptors that only exist under one meaning.
  assert.deepEqual(names(describeStyle("stamina map", { mode: "mania" })), ["skillset/streams", "streams/stamina"]);
  assert.equal(describeStyle("stamina map", { mode: "osu" }).ambiguous[0].term, "stamina");

  const flow = describeStyle("flow map");
  assert.equal(flow.ambiguous[0].term, "flow");
  assert.equal(flow.ambiguous[0].candidates.length, 2);

  const jack = describeStyle("jack map");
  assert.equal(jack.mode, "mania");
  assert.equal(jack.ambiguous[0].term, "jack");
  assert.equal(jack.ambiguous[0].candidates.length, 4);

  const convert = describeStyle("convert map");
  assert.equal(convert.ambiguous[0].term, "convert");
  assert.deepEqual(names(describeStyle("convert map", { mode: "taiko" })), ["style/convert"]);
  assert.deepEqual(names(describeStyle("convert map", { mode: "catch" })), ["style/convert"]);
});

test("conflicts are detected for contradictory descriptors", () => {
  const sv = describeStyle("low sv high sv");
  assert.equal(sv.conflicts.length, 1);
  assert.match(sv.conflicts[0].message, /low SV and high SV/);

  const hyper = describeStyle("catch map hyperwalks with no hyperdashes");
  assert.ok(hyper.conflicts.some((c) => /hyperdashes/.test(c.message)));

  const cleanMessy = describeStyle("clean messy map");
  assert.ok(cleanMessy.conflicts.some((c) => /Clean and messy/.test(c.message)));

  const selfNegating = describeStyle("tech map, no tech");
  assert.ok(selfNegating.conflicts.some((c) => /both requested and avoided/.test(c.message)));

  const parentAvoided = describeStyle("speed map without streams");
  // streams/speed implies skillset/streams, so avoiding its parent is a conflict.
  assert.ok(parentAvoided.conflicts.some((c) => /skillset\/streams/.test(c.message)));

  const compatible = describeStyle("tech map with clean jumps");
  assert.deepEqual(compatible.conflicts, []);
});

test("unsupported features are reported and negated unsupported features are ignored", () => {
  const storyboard = describeStyle("tech map with storyboard");
  assert.deepEqual(names(storyboard), ["skillset/tech"]);
  assert.equal(storyboard.unsupported[0].term, "storyboard");
  assert.match(storyboard.unsupported[0].message, /cannot generate storyboards/);

  assert.equal(describeStyle("collab map").unsupported[0].term, "collab");
  assert.equal(describeStyle("custom skin").unsupported[0].term, "custom skin");
  assert.equal(describeStyle("background video").unsupported[0].term, "background video");
  assert.equal(describeStyle("key sounds").unsupported[0].term, "keysounds");

  const noStoryboard = describeStyle("tech map with no storyboard");
  assert.deepEqual(noStoryboard.unsupported, []);
  assert.deepEqual(noStoryboard.unresolved, []);
  assert.deepEqual(names(noStoryboard), ["skillset/tech"]);
});

test("unresolved words and candidates are returned for agent interpretation", () => {
  const fast = describeStyle("fast tech map");
  assert.deepEqual(names(fast), ["skillset/tech"]);
  assert.deepEqual(fast.unresolved, ["fast"]);
  assert.ok(fast.candidates.some((c) => c.name === "streams/speed"));

  const cozy = describeStyle("cozy map");
  assert.deepEqual(cozy.descriptors, []);
  assert.deepEqual(cozy.unresolved, ["cozy"]);
  assert.ok(cozy.candidates.length > 0);

  // Difficulty/keycount phrasing is not style; the skill must extract it before calling this tool.
  const keyed = describeStyle("7K chordjack map");
  assert.deepEqual(keyed.unresolved, ["7k"]);
  assert.equal(keyed.mode, "mania");
});

test("old-school/iNiS/modern yield suggested year controls", () => {
  const old = describeStyle("old-school map");
  assert.deepEqual(names(old), ["expression/old-style revival"]);
  assert.deepEqual(old.suggestedControls, { year: 2012 });

  const inis = describeStyle("iNiS style");
  assert.deepEqual(names(inis), ["expression/iNiS-style"]);
  assert.deepEqual(inis.suggestedControls, { year: 2009 });

  const modern = describeStyle("modern tech map");
  assert.deepEqual(names(modern), ["skillset/tech"]);
  assert.deepEqual(modern.suggestedControls, { year: 2024 });

  // Explicit user year wins later in settings resolution; the resolver merely suggests.
  const explicit = describeStyle("old-school map", { mode: "taiko" });
  assert.equal(explicit.descriptors.length, 0);
  assert.equal(explicit.unsupported[0].term, "old-school");
});

test("describe tool can list the full catalog for a mode", () => {
  const listing = describeStyle("", { mode: "osu" });
  assert.equal(listing.queryProvided, false);
  assert.ok(listing.catalog);
  assert.equal(listing.catalog?.length, 79);
  assert.ok(listing.catalog?.every((entry) => entry.modes.includes("osu")));

  const mania = describeStyle("chordjack", { mode: "mania", includeCatalog: true });
  assert.ok(mania.catalog && mania.catalog.length === 59);
});

test("generation-time style resolution is strict", () => {
  const ok = resolveStyleForGeneration("tech map with wide jumps and no streams", "osu");
  assert.deepEqual(ok.errors, []);
  assert.deepEqual(ok.resolution.descriptors.map((d) => d.name), ["skillset/tech", "skillset/jumps", "jumps/wide"]);
  assert.deepEqual(ok.resolution.negativeDescriptors.map((d) => d.name), ["skillset/streams"]);

  const unresolved = resolveStyleForGeneration("fast tech map");
  assert.ok(unresolved.errors.some((e) => /Unresolved style term\(s\): fast/.test(e)));

  const ambiguous = resolveStyleForGeneration("stamina map");
  assert.ok(ambiguous.errors.some((e) => /more than one fitting interpretation/.test(e)));

  const conflict = resolveStyleForGeneration("low sv high sv");
  assert.ok(conflict.errors.some((e) => /low SV and high SV/.test(e)));

  const unsupported = resolveStyleForGeneration("tech map with storyboard");
  assert.ok(unsupported.errors.some((e) => /storyboard/.test(e)));

  const empty = resolveStyleForGeneration("osu map");
  assert.ok(empty.errors.some((e) => /did not resolve/.test(e)));
});

test("explicit descriptor validation is strict about vocabulary and modes", () => {
  const ok = validateExplicitDescriptors(["skillset/tech", "style/LN mixed"], "mania", "osu!mania");
  assert.deepEqual(ok.errors, []);
  assert.deepEqual(ok.canonical, ["skillset/tech", "style/LN mixed "]);

  const wrongMode = validateExplicitDescriptors(["style/chordjack"], "osu", "osu!standard");
  assert.equal(wrongMode.errors.length, 1);
  assert.match(wrongMode.errors[0], /not available for osu!standard/);

  const unknown = validateExplicitDescriptors(["skilset/tech"], "osu", "osu!standard");
  assert.equal(unknown.errors.length, 1);
  assert.match(unknown.errors[0], /Unknown descriptor/);
  assert.match(unknown.errors[0], /skillset\/tech/);

  const notGenerated = validateExplicitDescriptors(["gimmick/storyboard"], "osu", "osu!standard");
  assert.deepEqual(notGenerated.errors, []);
  assert.match(notGenerated.warnings[0], /cannot make the generator create that asset/);

  const deduped = validateExplicitDescriptors(["skillset/tech", "skillset/tech", "style/clean"], "osu", "osu!standard");
  assert.deepEqual(deduped.canonical, ["skillset/tech", "style/clean"]);
});
