import { MODE_LABELS, type DescriptorRef, type GenerateResult } from "../types";
import type { PreferencesSummary } from "./preferences";
import { formatDifficulty } from "./settings";

function formatStar(value: number | null): string {
  return value === null ? "not calculated" : `${value.toFixed(2)}★`;
}

function formatDescriptorLine(ref: DescriptorRef): string {
  const source = ref.source ? ` [${ref.source}]` : "";
  return `- \`${ref.name.trim()}\` — ${ref.description || ref.label}${source}`;
}

export function formatGenerateResult(result: GenerateResult): string {
  const lines: string[] = [];
  const actual = result.settings.actualStarRating;
  lines.push("Generated osu! map successfully.");
  lines.push("");
  lines.push(`- **.osz file:** ${result.oszPath}`);
  lines.push(`- **.osu copy:** ${result.osuPath}`);
  lines.push(`- **Song:** ${result.song.artist} — ${result.song.title}`);
  if (
    result.song.sourceTitle &&
    (result.song.sourceTitle !== result.song.title || (result.song.sourceArtist ?? "") !== result.song.artist)
  ) {
    lines.push(`- **YouTube source metadata:** ${result.song.sourceArtist ?? "Unknown Artist"} — ${result.song.sourceTitle}`);
  }
  lines.push(
    `- **Difficulty:** ${result.song.version} by ${result.song.creator} — target ${formatDifficulty(result.settings.targetStarRating)}★, actual ${formatStar(actual)}`,
  );
  let modeLine = `${MODE_LABELS[result.settings.mode]} (mode ${result.settings.modeId})`;
  if (result.settings.mode === "mania") modeLine += `, ${result.settings.keycount ?? 4}K`;
  lines.push(`- **Mode:** ${modeLine}`);
  if (result.map.bpmMin !== null) {
    const bpm = result.map.bpmMax !== null && result.map.bpmMax !== result.map.bpmMin
      ? `${result.map.bpmMin}–${result.map.bpmMax} BPM`
      : `${result.map.bpmMin} BPM`;
    lines.push(`- **Timing:** ${bpm}`);
  }
  if (result.map.hitObjectCount !== null) {
    lines.push(
      `- **Objects:** ${result.map.hitObjectCount} total` +
        (result.map.circleCount !== null
          ? ` (${result.map.circleCount} circles, ${result.map.sliderCount ?? 0} sliders, ${result.map.spinnerCount ?? 0} spinners` +
            `${(result.map.holdNoteCount ?? 0) > 0 ? `, ${result.map.holdNoteCount} hold notes` : ""})`
          : ""),
    );
  }
  lines.push(`- **Style year:** ${result.settings.yearStyle}`);
  lines.push(`- **Hitsounds:** ${result.settings.hitsounded ? "yes" : "no"}`);
  lines.push(`- **Guidance scale (cfgScale):** ${result.settings.cfgScale} [${result.style.sources.cfgScale ?? "default"}]`);
  lines.push(`- **Seed:** ${result.settings.seed}${result.provenance.seed === "auto" ? " (auto-generated; pass it explicitly to reproduce)" : ""}`);
  if (result.settings.superTiming) lines.push("- **Super timing:** enabled");
  if (result.settings.mapperId !== undefined) lines.push(`- **Mapper style ID:** ${result.settings.mapperId}`);
  lines.push(`- **Elapsed:** ${result.elapsedSeconds}s`);
  lines.push("");

  if (result.style.descriptors.length) {
    lines.push("**Applied style descriptors:**");
    for (const ref of result.style.descriptors) lines.push(formatDescriptorLine(ref));
  } else {
    lines.push("**Applied style descriptors:** none");
  }
  if (result.style.negativeDescriptors.length) {
    lines.push("**Avoided descriptors:**");
    for (const ref of result.style.negativeDescriptors) lines.push(formatDescriptorLine(ref));
  }

  const inherited = Object.entries(result.provenance).filter(
    ([key, source]) =>
      (source === "profile" || source === "install-defaults") &&
      !["warnings", "style", "descriptors", "negativeDescriptors"].includes(key),
  );
  if (inherited.length) {
    lines.push("");
    lines.push(
      "**Inherited defaults:** " +
        inherited.map(([key, source]) => `${key} (${source === "profile" ? "saved profile" : "install defaults"})`).join(", "),
    );
  }

  if (result.warnings.length) {
    lines.push("");
    lines.push("**Warnings:**");
    for (const warning of result.warnings) lines.push(`- ${warning}`);
  }

  lines.push("");
  lines.push(`**Artifacts:** log: ${result.logPath}; result JSON: ${result.artifacts.resultJson}; job folder: ${result.jobDir}`);
  lines.push("");
  lines.push(result.disclosure);
  lines.push("The .osz is ready to import by opening it with osu! (double-click or drag into the game).");
  return lines.join("\n");
}

export function formatPreferencesSummary(summary: PreferencesSummary): string {
  const profiles = Object.keys(summary.profiles);
  const lines: string[] = [];
  lines.push("Mapperatorinator preferences");
  lines.push(`- File: ${summary.preferencesPath}${summary.exists ? "" : " (not created yet)"}`);
  lines.push(`- Active profile: ${summary.activeProfile ?? "none"}`);
  lines.push(`- Saved profiles: ${profiles.length ? profiles.join(", ") : "none"}`);
  lines.push(`- Effective profile for this view: ${summary.effectiveProfile ?? "none"}`);
  if (summary.installDefaultsErrors.length) {
    lines.push(`- Plugin option defaults errors: ${summary.installDefaultsErrors.join(" ")}`);
  }
  if (summary.optionIssues.length) lines.push(`- Plugin option notes: ${summary.optionIssues.join(" ")}`);
  if (summary.diagnostics.length) {
    lines.push(`- Diagnostics: ${summary.diagnostics.map((d) => `${d.profile ? `[${d.profile}] ` : ""}${d.message}`).join(" ")}`);
  }
  if (summary.notes.length) lines.push(`- Notes: ${summary.notes.join(" ")}`);
  return lines.join("\n");
}
