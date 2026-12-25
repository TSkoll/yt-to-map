import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { registerTools } from "../src/tools";

test("tool registration exposes the five osu tools with complete input schemas", async () => {
  const tools = new Map<string, any>();
  const namespace: any[] = [];
  const fakeCtx: any = {
    options: {},
    location: { directory: process.cwd() },
    tool: {
      transform: async (callback: (editor: any) => void) => {
        callback({
          namespace: (ns: any) => namespace.push(ns),
          add: (tool: any) => tools.set(tool.name, tool),
          list: () => [...tools.values()],
          get: (name: string) => tools.get(name),
          remove: (name: string) => tools.delete(name),
          update: () => undefined,
        });
      },
    },
  };

  await registerTools(fakeCtx);
  assert.deepEqual([...tools.keys()].sort(), [
    "osu_describe_style",
    "osu_generate_map",
    "osu_preferences",
    "osu_setup",
    "osu_status",
  ]);

  for (const tool of tools.values()) {
    assert.equal(tool.input.type, "object");
    assert.equal(tool.input.additionalProperties, false);
    assert.equal(typeof tool.description, "string");
    assert.ok(tool.description.length > 40);
    assert.equal(tool.options.codemode, true);
    assert.equal(typeof tool.execute, "function");
  }

  const generate = tools.get("osu_generate_map");
  assert.deepEqual(generate.input.required, ["source"]);
  for (const key of [
    "source",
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
    "style",
    "profile",
    "title",
    "artist",
    "backgroundImage",
    "previewTime",
    "startTime",
    "endTime",
  ]) {
    assert.ok(generate.input.properties[key], `generate input should include ${key}`);
  }

  // Regression test: nested defaults must declare a real properties map, otherwise Code Mode
  // exposes it as an empty object and strips values.
  const prefs = tools.get("osu_preferences");
  const defaultsSchema = prefs.input.properties.defaults;
  assert.equal(defaultsSchema.type, "object");
  assert.equal(defaultsSchema.additionalProperties, false);
  assert.equal(typeof defaultsSchema.properties, "object");
  for (const key of ["difficulty", "creator", "mode", "descriptors", "negativeDescriptors", "cfgScale", "year", "outputDir"]) {
    assert.ok(defaultsSchema.properties[key], `defaults schema should include ${key}`);
  }
  assert.equal(defaultsSchema.properties.source, undefined);
  assert.equal(defaultsSchema.properties.title, undefined);

  const describe = tools.get("osu_describe_style");
  assert.deepEqual(describe.input.properties.mode.enum, ["osu", "taiko", "catch", "mania"]);

  const setup = tools.get("osu_setup");
  assert.deepEqual(Object.keys(setup.input.properties).sort(), ["repair", "updateYtDlp"]);
});

test("osu_preferences and osu_describe_style execute through the tool layer with nested defaults", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "opencode-mapperatorinator-tool-"));
  try {
    const tools = new Map<string, any>();
    const permissionCalls: any[] = [];
    const fakeCtx: any = {
      options: { dataDir: dir },
      location: { directory: dir },
      tool: {
        transform: async (callback: (editor: any) => void) => {
          callback({
            add: (tool: any) => tools.set(tool.name, tool),
          });
        },
      },
      permission: {
        assert: async (input: any) => {
          permissionCalls.push(input);
        },
      },
    };
    await registerTools(fakeCtx);

    const progressCalls: any[] = [];
    const toolContext: any = {
      sessionID: "ses_test",
      agent: "build",
      messageID: "msg_test",
      id: "call_test",
      signal: new AbortController().signal,
      progress: async (meta: any) => progressCalls.push(meta),
    };

    const describe = tools.get("osu_describe_style");
    const describeResult = await describe.execute(
      { query: "tech map with wide jumps and no streams", mode: "osu" },
      toolContext,
    );
    const described = JSON.parse(describeResult.content);
    assert.deepEqual(described.descriptors.map((d: any) => d.name), ["skillset/tech", "skillset/jumps", "jumps/wide"]);
    assert.deepEqual(described.negativeDescriptors.map((d: any) => d.name), ["skillset/streams"]);
    assert.equal(described.mode, "osu");
    assert.equal(permissionCalls.length, 0);

    const preferences = tools.get("osu_preferences");
    const setResult = await preferences.execute(
      {
        action: "set",
        profile: "tool-test",
        defaults: {
          difficulty: 6.5,
          creator: "ToolPilot",
          mode: "osu",
          descriptors: described.descriptors.map((d: any) => d.name),
          negativeDescriptors: described.negativeDescriptors.map((d: any) => d.name),
          cfgScale: 1.5,
        },
      },
      toolContext,
    );
    assert.equal(permissionCalls.length, 1);
    assert.equal(permissionCalls[0].action, "osu_preferences");
    assert.deepEqual(permissionCalls[0].resources, ["tool-test"]);
    assert.match(setResult.content, /Saved 6 default field/);
    assert.match(setResult.content, /tool-test/);
    assert.match(setResult.content, /"activeProfile": "tool-test"/);
    assert.match(setResult.content, /"descriptors": \[/);

    const onDisk = JSON.parse(readFileSync(path.join(dir, "preferences.json"), "utf8"));
    assert.deepEqual(onDisk.profiles["tool-test"].descriptors, ["skillset/tech", "skillset/jumps", "jumps/wide"]);
    assert.equal(onDisk.activeProfile, "tool-test");

    // The describe tool picks up the active profile's default mode (mania here) for generic wording.
    await preferences.execute({ action: "set", profile: "mania-mode", defaults: { mode: "mania", difficulty: 5 } }, toolContext);
    await preferences.execute({ action: "use", profile: "mania-mode" }, toolContext);
    const maniaDescribe = JSON.parse((await describe.execute({ query: "jump map" }, toolContext)).content);
    assert.equal(maniaDescribe.mode, "mania");
    assert.equal(maniaDescribe.profile, "mania-mode");
    assert.deepEqual(maniaDescribe.descriptors.map((d: any) => d.name), ["style/jumpstream"]);

    const show = await preferences.execute({ action: "show" }, toolContext);
    assert.match(show.content, /Active profile: mania-mode/);

    const unset = await preferences.execute({ action: "unset", profile: "tool-test", keys: ["cfgScale"] }, toolContext);
    assert.match(unset.content, /Removed 1 default/);

    // Illegal operations surface as Tool.Errors rather than returning success output.
    await assert.rejects(
      () => preferences.execute({ action: "set", profile: "tool-test", defaults: { descriptors: ["not-a-tag"] } }, toolContext),
      /Unknown descriptor/,
    );
    await assert.rejects(() => preferences.execute({ action: "use", profile: "nope" }, toolContext), /does not exist/);
    await assert.rejects(
      () => describe.execute({ query: "tech map", mode: "invalid" }, toolContext),
      /mode must be one of/,
    );
    assert.ok(progressCalls.some((meta) => typeof meta.status === "string"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
