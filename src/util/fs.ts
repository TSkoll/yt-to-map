import { createHash, randomBytes } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

export function ensureDir(dir: string): string {
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function existsSyncSafe(p: string | undefined | null): boolean {
  if (!p) return false;
  try {
    return existsSync(p);
  } catch {
    return false;
  }
}

export function readJsonFile<T>(filePath: string): T {
  return JSON.parse(readFileSync(filePath, "utf8")) as T;
}

export function writeJsonFile(filePath: string, value: unknown): void {
  ensureDir(path.dirname(filePath));
  writeFileSync(filePath, JSON.stringify(value, null, 2) + "\n", "utf8");
}

/** Write JSON through a sibling temp file, then rename into place. */
export function writeJsonAtomic(filePath: string, value: unknown): void {
  ensureDir(path.dirname(filePath));
  const tmp = `${filePath}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", "utf8");
  try {
    renameSync(tmp, filePath);
  } catch (error) {
    // Windows can refuse to replace a file that another process has open momentarily.
    try {
      rmSync(filePath, { force: true });
      renameSync(tmp, filePath);
    } catch {
      rmSync(tmp, { force: true });
      throw error;
    }
  }
}

export function writeTextFile(filePath: string, text: string): void {
  ensureDir(path.dirname(filePath));
  writeFileSync(filePath, text, "utf8");
}

export function removeIfExists(p: string): void {
  rmSync(p, { recursive: true, force: true });
}

export function readDirSafe(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

export function isDirectory(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

export function isFile(p: string): boolean {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

export function fileSize(p: string): number {
  try {
    return statSync(p).size;
  } catch {
    return 0;
  }
}

export function sha256File(filePath: string): string {
  return createHash("sha256").update(readFileSync(filePath)).digest("hex");
}

export function copyFileEnsured(source: string, dest: string): void {
  ensureDir(path.dirname(dest));
  copyFileSync(source, dest);
}

export function randomId(bytes = 4): string {
  return randomBytes(bytes).toString("hex");
}

export function timestampId(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}_` +
    `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  );
}

const RESERVED_WINDOWS_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/** Make a single path component that is safe on Windows, Linux and inside .osz archives. */
export function sanitizePathComponent(input: string, fallback = "untitled", maxLength = 120): string {
  let name = (input || "")
    .normalize("NFC")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/[<>:"/\\|?*]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/g, "");

  if (!name) name = fallback;
  if (RESERVED_WINDOWS_NAMES.test(name)) name = `_${name}`;
  if (name.length > maxLength) {
    const ext = path.extname(name);
    const stem = name.slice(0, Math.max(1, maxLength - ext.length));
    name = `${stem.trimEnd()}${ext}`;
  }
  return name;
}

/** Normalize user-provided extra beatmap tags into space-free tokens. */
export function normalizeTagToken(tag: string): string {
  return tag
    .trim()
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/\s+/g, "_")
    .slice(0, 80);
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GiB`;
}

export function slugifyAscii(input: string, maxLength = 48): string {
  return (
    input
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, maxLength) || "map"
  );
}
