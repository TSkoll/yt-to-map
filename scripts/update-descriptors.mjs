// Regenerate runtime/descriptors.json from the pinned Mapperatorinator commit and V32 tokenizer.
// Usage: node scripts/update-descriptors.mjs
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(readFileSync(path.join(root, "runtime", "manifest.json"), "utf8"));
const commit = manifest.mapperatorinator.commit;
const model = manifest.mapperatorinator.model;

const tagsUrl = `https://raw.githubusercontent.com/OliBomby/Mapperatorinator/${commit}/datasets/tags_2026.json`;
const tokenizerUrl = `https://huggingface.co/${model}/resolve/main/gamemode%3D0/tokenizer.json`;

const tagData = await (await fetch(tagsUrl)).json();
const tokenizer = await (await fetch(tokenizerUrl)).json();
const vocab = new Set(Object.keys(tokenizer.descriptor_idx || {}));
const modes = ["osu", "taiko", "catch", "mania"];
const byName = new Map();

for (const tag of tagData.tags) {
  const exact = vocab.has(tag.name)
    ? tag.name
    : [...vocab].find((name) => name.trim() === String(tag.name).trim());
  if (!exact) continue;
  let entry = byName.get(exact);
  if (!entry) {
    const [group, ...rest] = exact.split("/");
    entry = { name: exact, group, label: rest.join("/").trim(), descriptions: {} };
    byName.set(exact, entry);
  }
  const description = (tag.description || "").trim();
  if (tag.ruleset_id === null || tag.ruleset_id === undefined) {
    for (const mode of modes) if (!entry.descriptions[mode]) entry.descriptions[mode] = description;
  } else {
    const mode = modes[tag.ruleset_id];
    if (mode && !entry.descriptions[mode]) entry.descriptions[mode] = description;
  }
}

const entries = [...byName.values()]
  .map((entry) => {
    const presentModes = modes.filter((mode) => entry.descriptions[mode]);
    const uniqueDescriptions = [...new Set(presentModes.map((mode) => entry.descriptions[mode]))];
    return {
      name: entry.name,
      group: entry.group,
      label: entry.label,
      description: uniqueDescriptions.length === 1 ? uniqueDescriptions[0] : "",
      descriptions: entry.descriptions,
      modes: presentModes,
    };
  })
  .sort((a, b) => a.group.localeCompare(b.group) || a.label.localeCompare(b.label));

const missing = [...vocab].filter((name) => !byName.has(name));
if (missing.length) {
  console.error(`Tokenizer contains ${missing.length} descriptor(s) with no tag metadata: ${missing.join(", ")}`);
  process.exitCode = 1;
}

const out = {
  schemaVersion: 1,
  source: {
    repository: "OliBomby/Mapperatorinator",
    commit,
    path: "datasets/tags_2026.json",
    model,
    note: "Exact V32 descriptor vocabulary; descriptions from osu! user tags metadata in the pinned Mapperatorinator repository.",
  },
  count: entries.length,
  tags: entries,
};
writeFileSync(path.join(root, "runtime", "descriptors.json"), JSON.stringify(out, null, 2) + "\n");
console.log(`Wrote ${entries.length} descriptors for ${model} (${commit.slice(0, 10)}).`);
