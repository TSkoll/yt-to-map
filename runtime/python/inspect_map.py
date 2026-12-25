"""Inspect a generated .osu/.osz pair and compute its real star rating with rosu-pp-py.

Usage: python inspect_map.py --osu map.osu --osz map.osz
Prints one line prefixed with MAP_JSON= containing the result.
"""

import argparse
import json
import math
import os
import sys
import traceback
import zipfile


def parse_osu_file(path: str) -> dict:
    with open(path, "r", encoding="utf-8-sig", errors="replace") as handle:
        lines = handle.read().splitlines()

    section = ""
    general = {}
    metadata = {}
    difficulty = {}
    timing_points = []
    hit_objects = []
    events = []

    for raw in lines:
        line = raw.strip()
        if not line or line.startswith("//"):
            continue
        if line.startswith("[") and line.endswith("]"):
            section = line[1:-1].strip()
            continue
        if section == "General" and ":" in line:
            key, value = line.split(":", 1)
            general[key.strip()] = value.strip()
        elif section == "Metadata" and ":" in line:
            key, value = line.split(":", 1)
            metadata[key.strip()] = value.strip()
        elif section == "Difficulty" and ":" in line:
            key, value = line.split(":", 1)
            difficulty[key.strip()] = value.strip()
        elif section == "TimingPoints":
            timing_points.append(line)
        elif section == "HitObjects":
            hit_objects.append(line)
        elif section == "Events":
            events.append(line)

    def as_float(mapping, key, default=None):
        try:
            value = mapping.get(key)
            return float(value) if value is not None else default
        except (TypeError, ValueError):
            return default

    bpm_values = []
    offsets = []
    for line in timing_points:
        parts = line.split(",")
        if len(parts) < 2:
            continue
        try:
            beat_length = float(parts[1])
            uninherited = parts[6].strip() == "1" if len(parts) > 6 else beat_length > 0
            offset = float(parts[0])
        except ValueError:
            continue
        offsets.append(offset)
        if uninherited and beat_length > 0:
            bpm_values.append(60000.0 / beat_length)

    counts = {"circles": 0, "sliders": 0, "spinners": 0, "holdNotes": 0}
    start_times = []
    end_times = []
    for line in hit_objects:
        parts = line.split(",")
        if len(parts) < 4:
            continue
        try:
            time = float(parts[2])
            obj_type = int(parts[3])
        except ValueError:
            continue
        start_times.append(time)
        end = time
        if obj_type & 1:
            counts["circles"] += 1
        elif obj_type & 2:
            counts["sliders"] += 1
            try:
                length = float(parts[7])
                slides = int(float(parts[6])) if len(parts) > 6 else 1
                # Approximate visual length without full SV math; only used as a fallback duration hint.
                end = time + max(1.0, length / 100.0)
            except (ValueError, IndexError):
                pass
        elif obj_type & 8:
            counts["spinners"] += 1
            if len(parts) > 5:
                try:
                    end = float(parts[5])
                except ValueError:
                    pass
        elif obj_type & 128:
            counts["holdNotes"] += 1
            if len(parts) > 5:
                try:
                    end = float(parts[5])
                except ValueError:
                    pass
        end_times.append(end)

    background_name = None
    for line in events:
        parts = line.split(",")
        if len(parts) >= 3 and parts[0].strip() == "0" and parts[1].strip() == "0":
            background_name = parts[2].strip().strip('"')
            break

    length_seconds = None
    if start_times and end_times:
        length_seconds = round(max(0.0, (max(end_times) - min(start_times)) / 1000.0), 2)

    return {
        "modeId": int(general.get("Mode", "0") or 0),
        "audioFilename": general.get("AudioFilename", ""),
        "metadata": metadata,
        "difficulty": difficulty,
        "timing": {
            "bpms": bpm_values,
            "bpmMin": round(min(bpm_values), 2) if bpm_values else None,
            "bpmMax": round(max(bpm_values), 2) if bpm_values else None,
            "firstOffset": offsets[0] if offsets else None,
            "timingPointCount": len(timing_points),
        },
        "counts": counts,
        "hitObjectCount": len(start_times),
        "lengthSeconds": length_seconds,
        "backgroundName": background_name,
    }


def inspect_zip(osz_path: str, parsed: dict) -> dict:
    info = {
        "valid": False,
        "entries": 0,
        "hasOsu": False,
        "hasAudio": False,
        "hasBackground": False,
    }
    if not osz_path or not os.path.isfile(osz_path):
        info["error"] = "osz file does not exist"
        return info
    try:
        with zipfile.ZipFile(osz_path, "r") as archive:
            bad = archive.testzip()
            if bad is not None:
                info["error"] = f"corrupt zip entry: {bad}"
                return info
            names = archive.namelist()
            info["entries"] = len(names)
            normalized = []
            for name in names:
                normalized_name = name.replace("\\", "/")
                if normalized_name.startswith("/") or ".." in normalized_name.split("/"):
                    info["error"] = f"unsafe zip entry path: {name}"
                    return info
                normalized.append(normalized_name)
            lower_names = [n.lower() for n in normalized]
            info["hasOsu"] = any(n.endswith(".osu") for n in lower_names)
            audio_name = (parsed.get("audioFilename") or "").replace("\\", "/").lower()
            audio_base = os.path.basename(audio_name)
            if audio_base:
                info["hasAudio"] = audio_base in [os.path.basename(n) for n in lower_names]
            else:
                info["hasAudio"] = any(n.endswith((".mp3", ".ogg", ".wav", ".m4a", ".flac")) for n in lower_names)
            bg_name = (parsed.get("backgroundName") or "").replace("\\", "/").lower()
            bg_base = os.path.basename(bg_name)
            if bg_base:
                info["hasBackground"] = bg_base in [os.path.basename(n) for n in lower_names]
            else:
                info["hasBackground"] = any(n.endswith((".jpg", ".jpeg", ".png")) for n in lower_names)
            info["valid"] = bool(info["hasOsu"] and info["hasAudio"])
    except Exception as exc:
        info["error"] = str(exc)
    return info


def calculate_stars(osu_path: str) -> tuple:
    try:
        from rosu_pp_py import Beatmap, Difficulty

        beatmap = Beatmap(path=osu_path)
        attrs = Difficulty().calculate(beatmap)
        stars = float(attrs.stars)
        max_combo = getattr(attrs, "max_combo", None)
        return stars, int(max_combo) if max_combo is not None else None, None
    except Exception as first_error:
        try:
            from rosu_pp_py import Beatmap, Calculator

            beatmap = Beatmap(path=osu_path)
            calc = Calculator()
            attrs = calc.difficulty(beatmap)
            stars = float(attrs.stars)
            max_combo = getattr(attrs, "max_combo", None)
            return stars, int(max_combo) if max_combo is not None else None, None
        except Exception as second_error:
            return None, None, f"{first_error}; fallback: {second_error}"


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--osu", required=True)
    parser.add_argument("--osz", required=False, default="")
    args = parser.parse_args()

    result = {
        "starRating": None,
        "maxCombo": None,
        "mode": None,
        "title": None,
        "artist": None,
        "creator": None,
        "version": None,
        "tags": None,
        "bpmMin": None,
        "bpmMax": None,
        "lengthSeconds": None,
        "hitObjectCount": None,
        "circleCount": None,
        "sliderCount": None,
        "spinnerCount": None,
        "holdNoteCount": None,
        "zip": {"valid": False, "entries": 0, "hasOsu": False, "hasAudio": False, "hasBackground": False},
    }

    try:
        parsed = parse_osu_file(args.osu)
        metadata = parsed["metadata"]
        result.update(
            {
                "mode": str(parsed["modeId"]),
                "title": metadata.get("Title"),
                "artist": metadata.get("Artist"),
                "creator": metadata.get("Creator"),
                "version": metadata.get("Version"),
                "tags": metadata.get("Tags"),
                "bpmMin": parsed["timing"]["bpmMin"],
                "bpmMax": parsed["timing"]["bpmMax"],
                "lengthSeconds": parsed["lengthSeconds"],
                "hitObjectCount": parsed["hitObjectCount"],
                "circleCount": parsed["counts"]["circles"],
                "sliderCount": parsed["counts"]["sliders"],
                "spinnerCount": parsed["counts"]["spinners"],
                "holdNoteCount": parsed["counts"]["holdNotes"],
                "zip": inspect_zip(args.osz, parsed),
            }
        )
        stars, max_combo, error = calculate_stars(args.osu)
        result["starRating"] = round(stars, 4) if stars is not None and math.isfinite(stars) else None
        result["maxCombo"] = max_combo
        if error:
            result["starRatingError"] = error
    except Exception as exc:
        result["error"] = f"{exc}\n{traceback.format_exc(limit=3)}"

    print("MAP_JSON=" + json.dumps(result, ensure_ascii=True), flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
