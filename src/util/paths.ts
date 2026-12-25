import os from "node:os";
import path from "node:path";
import { accessSync, constants as fsConstants, existsSync, statSync } from "node:fs";

export function expandHome(input: string): string {
  const value = input.trim();
  if (value === "~") return os.homedir();
  if (value.startsWith("~/") || value.startsWith("~\\")) {
    return path.join(os.homedir(), value.slice(2));
  }
  return value;
}

export function resolveFrom(baseDir: string, input: string): string {
  return path.resolve(baseDir, expandHome(input));
}

export function defaultDataDir(): string {
  if (process.platform === "win32") {
    const base = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
    return path.join(base, "opencode-mapperatorinator");
  }
  const base = process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share");
  return path.join(base, "opencode-mapperatorinator");
}

export function isExecutableFile(filePath: string): boolean {
  try {
    const st = statSync(filePath);
    if (!st.isFile()) return false;
    if (process.platform !== "win32") {
      accessSync(filePath, fsConstants.X_OK);
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Locate an executable on PATH without invoking a shell. On Windows, PATHEXT is honoured.
 */
export function findExecutable(name: string, extraDirs: string[] = []): string | undefined {
  const hasSep = name.includes("/") || name.includes("\\") || path.isAbsolute(name);
  if (hasSep) {
    const candidate = path.resolve(expandHome(name));
    return isExecutableFile(candidate) ? candidate : undefined;
  }

  const pathValue = process.env.PATH || process.env.Path || "";
  const dirs = [...extraDirs, ...pathValue.split(path.delimiter)].filter(Boolean);
  const exts =
    process.platform === "win32"
      ? ["", ...(process.env.PATHEXT || ".EXE;.CMD;.BAT;.COM").split(";").filter(Boolean)]
      : [""];

  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, name.toLowerCase().endsWith(ext.toLowerCase()) && ext ? name : name + ext);
      if (isExecutableFile(candidate)) return candidate;
    }
  }
  return undefined;
}

export function findNvidiaSmi(): string | undefined {
  const extra: string[] = [];
  if (process.platform === "win32") {
    const systemRoot = process.env.SystemRoot || "C:\\Windows";
    extra.push(path.join(systemRoot, "System32"), path.join(systemRoot, "Sysnative"));
  }
  return findExecutable("nvidia-smi", extra);
}

export function findFfmpegPair(preferredFfmpeg?: string, preferredFfprobe?: string): {
  ffmpeg?: string;
  ffprobe?: string;
} {
  const ffmpeg = preferredFfmpeg ? findExecutable(preferredFfmpeg) : findExecutable("ffmpeg", ["/usr/bin", "/usr/local/bin"]);
  const ffprobeDir = ffmpeg ? [path.dirname(ffmpeg)] : ["/usr/bin", "/usr/local/bin"];
  const ffprobe = preferredFfprobe
    ? findExecutable(preferredFfprobe)
    : findExecutable("ffprobe", ffprobeDir);
  return { ffmpeg, ffprobe };
}

export function runtimeLayout(dataDir: string) {
  const runtime = path.join(dataDir, "runtime");
  const toolExt = process.platform === "win32" ? ".exe" : "";
  const venvDir = path.join(runtime, "venv");
  const ytdlpVenvDir = path.join(runtime, "ytdlp-venv");
  return {
    dataDir,
    runtimeDir: runtime,
    toolsDir: path.join(runtime, "tools"),
    pythonInstallDir: path.join(runtime, "python"),
    uvPath: path.join(runtime, "tools", `uv${toolExt}`),
    denoPath: path.join(runtime, "tools", `deno${toolExt}`),
    venvDir,
    ytdlpVenvDir,
    pythonPath:
      process.platform === "win32"
        ? path.join(venvDir, "Scripts", "python.exe")
        : path.join(venvDir, "bin", "python"),
    ytdlpPythonPath:
      process.platform === "win32"
        ? path.join(ytdlpVenvDir, "Scripts", "python.exe")
        : path.join(ytdlpVenvDir, "bin", "python"),
    ytdlpPath:
      process.platform === "win32"
        ? path.join(ytdlpVenvDir, "Scripts", "yt-dlp.exe")
        : path.join(ytdlpVenvDir, "bin", "yt-dlp"),
    mapperatorinatorDir: path.join(runtime, "Mapperatorinator"),
    statePath: path.join(runtime, "state.json"),
    setupLogsDir: path.join(runtime, "logs"),
    cacheDir: path.join(dataDir, "cache"),
    uvCacheDir: path.join(dataDir, "cache", "uv"),
    hfHome: path.join(dataDir, "cache", "huggingface"),
    jobsDir: path.join(dataDir, "jobs"),
    defaultMapsDir: path.join(dataDir, "maps"),
    preferencesPath: path.join(dataDir, "preferences.json"),
    operationLockPath: path.join(dataDir, "operation.lock"),
    logsDir: path.join(dataDir, "logs"),
  };
}

export type RuntimeLayout = ReturnType<typeof runtimeLayout>;

export function whichOrUndefined(name: string, extraDirs: string[] = []): string | undefined {
  return findExecutable(name, extraDirs);
}

export function exists(p: string | undefined | null): p is string {
  return !!p && existsSync(p);
}
