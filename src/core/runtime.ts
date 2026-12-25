import { createHash } from "node:crypto";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { statfsSync } from "node:fs";
import path from "node:path";
import { unzipSync } from "fflate";
import {
  BUNDLED_PYTHON_DIR,
  DEFAULT_LIMITS,
  loadManifest,
  platformKey,
  type RuntimeManifest,
} from "../constants";
import type { GpuBackend, PluginConfig } from "../types";
import { detectAmdGpus, type AmdGpuInfo } from "./backend";
import { ensureDir, readJsonFile, removeIfExists, timestampId, writeJsonAtomic, writeTextFile } from "../util/fs";
import { acquireLock, LockBusyError } from "../util/lock";
import {
  findExecutable,
  findFfmpegPair,
  findNvidiaSmi,
  runtimeLayout,
  type RuntimeLayout,
} from "../util/paths";
import { runCommand, runCommandSync, tailLines } from "../util/process";
import { ProgressReporter, type ProgressFn } from "../util/progress";

export interface RuntimeState {
  schemaVersion: 1;
  manifestSchemaVersion: number;
  commit: string;
  model: string;
  installedAt: string;
  updatedAt: string;
  uvVersion: string;
  denoVersion: string;
  pythonVersion: string;
  torch: string;
  /** Selected GPU backend. Absent in state files written by older plugin versions. */
  gpuBackend?: GpuBackend;
  torchCudaBuild: string | null;
  torchHipVersion?: string | null;
  torchRocmVersion?: string | null;
  cudaDevice: string | null;
  cudaCapability?: string;
  bf16Supported?: boolean;
  ytdlpVersion: string;
  imports?: Record<string, string>;
}

export interface EnvironmentCheck {
  platformKey?: string;
  ffmpeg?: string;
  ffprobe?: string;
  gpuBackend?: GpuBackend;
  nvidiaSmi?: string;
  gpuName?: string;
  gpuDriver?: string;
  gpuMemoryMiB?: number;
  gpuArch?: string;
  amdGpus?: AmdGpuInfo[];
  selectedAmdGpuIndex?: number;
  amdGpuCount?: number;
  git?: string;
  tar?: string;
  freeDiskGb?: number;
  cookiesFileExists?: boolean;
  issues: string[];
  gpuOutput?: string;
  gpuError?: string;
}

const BACKEND_LABELS: Record<GpuBackend, string> = {
  cuda: "CUDA",
  rocm: "ROCm",
  cpu: "CPU",
};

export function backendLabel(backend: GpuBackend | undefined): string {
  return backend ? BACKEND_LABELS[backend] : "unknown";
}

export class RuntimeSetupError extends Error {
  constructor(
    message: string,
    public readonly logPath?: string,
    public readonly details?: string,
  ) {
    super(message);
    this.name = "RuntimeSetupError";
  }
}

function readStateSafe(statePath: string): RuntimeState | undefined {
  if (!existsSync(statePath)) return undefined;
  try {
    return readJsonFile<RuntimeState>(statePath);
  } catch {
    return undefined;
  }
}

export function readRuntimeState(layout: RuntimeLayout): RuntimeState | undefined {
  return readStateSafe(layout.statePath);
}

export interface RuntimeReadiness {
  ready: boolean;
  state?: RuntimeState;
  reason?: string;
}

/** Resolve the backend of an installed runtime, including state files written before gpuBackend existed. */
export function inferRuntimeBackend(state: RuntimeState): GpuBackend | undefined {
  if (state.gpuBackend) return state.gpuBackend;
  if (state.torchHipVersion || state.torchRocmVersion || /rocm/i.test(state.torch)) return "rocm";
  if (state.torchCudaBuild || /\+cu\d+/.test(state.torch)) return "cuda";
  if (/\+cpu/.test(state.torch)) return "cpu";
  return undefined;
}

export function checkRuntimeReady(
  layout: RuntimeLayout,
  manifest = loadManifest(),
  expectedBackend?: GpuBackend,
): RuntimeReadiness {
  const state = readStateSafe(layout.statePath);
  if (!state) return { ready: false, reason: "Runtime is not installed yet. Run osu_setup." };
  if (state.schemaVersion !== 1 || state.manifestSchemaVersion !== manifest.schemaVersion) {
    return { ready: false, state, reason: "Runtime state was created for a different plugin/manifest version. Run osu_setup to reinstall." };
  }
  if (state.commit !== manifest.mapperatorinator.commit) {
    return { ready: false, state, reason: "Runtime uses a different Mapperatorinator commit. Run osu_setup to update." };
  }
  const installedBackend = inferRuntimeBackend(state);
  if (expectedBackend && installedBackend && installedBackend !== expectedBackend) {
    return {
      ready: false,
      state,
      reason: `Runtime is installed for ${installedBackend} but the selected backend is ${expectedBackend}. Run osu_setup with repair enabled to reinstall.`,
    };
  }
  const required: Array<[string, string]> = [
    ["Python environment", layout.pythonPath],
    ["yt-dlp environment", layout.ytdlpPath],
    ["Mapperatorinator source", path.join(layout.mapperatorinatorDir, "inference.py")],
    ["uv", layout.uvPath],
    ["Deno", layout.denoPath],
  ];
  for (const [label, file] of required) {
    if (!existsSync(file)) {
      return { ready: false, state, reason: `${label} is missing at ${file}. Run osu_setup with repair enabled.` };
    }
  }
  return { ready: true, state };
}

function freeDiskGb(target: string): number | undefined {
  let current = path.resolve(target);
  // Walk up until an existing directory is found.
  for (let i = 0; i < 12; i++) {
    try {
      if (existsSync(current)) {
        const stats = statfsSync(current);
        return Number(stats.bavail) * Number(stats.bsize) / (1024 * 1024 * 1024);
      }
    } catch {
      // Try the parent directory.
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return undefined;
}

function parseNvidiaSmi(output: string): { name?: string; driver?: string; memoryMiB?: number } {
  const line = output.split(/\r?\n/).map((l) => l.trim()).find(Boolean);
  if (!line) return {};
  const parts = line.split(",").map((p) => p.trim());
  const memory = parts[2] !== undefined ? Number(parts[2]) : NaN;
  return {
    name: parts[0] || undefined,
    driver: parts[1] || undefined,
    memoryMiB: Number.isFinite(memory) ? memory : undefined,
  };
}

type GpuDetectionConfig = Pick<PluginConfig, "ffmpegPath" | "ffprobePath" | "cookiesFile" | "gpuBackend">;

export function checkEnvironment(layout: RuntimeLayout, config: GpuDetectionConfig): EnvironmentCheck {
  const issues: string[] = [];
  const check: EnvironmentCheck = { issues };

  try {
    check.platformKey = platformKey();
  } catch (error) {
    issues.push(error instanceof Error ? error.message : String(error));
  }

  check.ffmpeg = config.ffmpegPath;
  check.ffprobe = config.ffprobePath;
  if (!check.ffmpeg || !check.ffprobe) {
    const pair = findFfmpegPair(config.ffmpegPath, config.ffprobePath);
    check.ffmpeg = check.ffmpeg ?? pair.ffmpeg;
    check.ffprobe = check.ffprobe ?? pair.ffprobe;
  }
  if (!check.ffmpeg) issues.push("ffmpeg was not found. Install ffmpeg and make sure it is on PATH (or set plugin option ffmpegPath).");
  if (!check.ffprobe) issues.push("ffprobe was not found. It normally ships with ffmpeg; make sure it is on PATH (or set ffprobePath).");

  const preference = config.gpuBackend ?? "auto";
  let cudaError: string | undefined;
  let rocmError: string | undefined;

  if (preference === "cuda" || preference === "auto") {
    check.nvidiaSmi = findNvidiaSmi();
    if (!check.nvidiaSmi) {
      cudaError = "nvidia-smi was not found";
      check.gpuError = cudaError;
    } else {
      const gpu = runCommandSync(
        check.nvidiaSmi,
        ["--query-gpu=name,driver_version,memory.total", "--format=csv,noheader,nounits"],
        8000,
      );
      if (!gpu.ok) {
        cudaError = `nvidia-smi failed: ${gpu.error || gpu.stderr || `exited with status ${gpu.status}`}`;
        check.gpuError = cudaError;
      } else {
        check.gpuOutput = gpu.stdout;
        const parsed = parseNvidiaSmi(gpu.stdout);
        check.gpuBackend = "cuda";
        check.gpuName = parsed.name;
        check.gpuDriver = parsed.driver;
        check.gpuMemoryMiB = parsed.memoryMiB;
      }
    }
  }

  if (!check.gpuBackend && (preference === "rocm" || preference === "auto")) {
    if (process.platform !== "linux") {
      rocmError = "AMD ROCm is only supported on Linux";
    } else {
      const amd = detectAmdGpus();
      check.amdGpus = amd.gpus;
      if (amd.available && amd.selection) {
        const selected = amd.selection.gpu;
        check.gpuBackend = "rocm";
        check.gpuName = `AMD GPU (${selected.arch})`;
        check.gpuArch = selected.arch;
        check.selectedAmdGpuIndex = amd.selection.index;
        check.amdGpuCount = amd.selection.count;
        const memoryBytes = selected.vramBytes ?? selected.memBankBytes;
        if (memoryBytes !== undefined) check.gpuMemoryMiB = Math.round(memoryBytes / (1024 * 1024));
      } else {
        rocmError = amd.reason ?? "no usable AMD GPU was found";
      }
    }
  }

  if (!check.gpuBackend && preference === "cpu") {
    check.gpuBackend = "cpu";
  }

  if (!check.gpuBackend) {
    if (preference === "auto") {
      const details = [cudaError ? `CUDA: ${cudaError}.` : "", rocmError ? `ROCm: ${rocmError}.` : ""]
        .filter(Boolean)
        .join(" ");
      issues.push(
        `No supported GPU backend was detected.${details ? ` ${details}` : ""} Install an NVIDIA GPU driver or use a Linux AMD GPU with KFD, or set plugin option gpuBackend to "cpu" (very slow).`,
      );
    } else if (preference === "cuda") {
      issues.push(`CUDA backend requested but unavailable: ${cudaError ?? "unknown error"}.`);
    } else if (preference === "rocm") {
      issues.push(`ROCm backend requested but unavailable: ${rocmError ?? "unknown error"}.`);
    }
  }

  const gitPath = findExecutable("git");
  if (gitPath) check.git = gitPath;
  else issues.push("git was not found. It is required to install Mapperatorinator's slider dependency from GitHub.");

  const tarPath = findExecutable("tar");
  if (tarPath) check.tar = tarPath;
  else issues.push("tar was not found. It is required to unpack the Mapperatorinator source archive.");

  check.freeDiskGb = freeDiskGb(layout.dataDir);
  const minFreeDiskGb =
    check.gpuBackend === "rocm" ? DEFAULT_LIMITS.minFreeDiskGbRocm : DEFAULT_LIMITS.minFreeDiskGb;
  if (check.freeDiskGb !== undefined && check.freeDiskGb < minFreeDiskGb) {
    issues.push(
      `Only ${check.freeDiskGb.toFixed(1)} GiB free on the data directory volume; at least ~${minFreeDiskGb} GiB is recommended for PyTorch, the runtime and model weights${
        check.gpuBackend === "rocm" ? " (the ROCm PyTorch wheel bundles the ROCm libraries)" : ""
      }.`,
    );
  }

  if (config.cookiesFile) {
    check.cookiesFileExists = existsSync(config.cookiesFile);
    if (!check.cookiesFileExists) {
      issues.push(`Plugin option cookiesFile points to a missing file: ${config.cookiesFile}`);
    }
  }
  return check;
}

export function isModelCached(hfHome: string, modelId: string): boolean {
  const repoDirName = `models--${modelId.replace(/\//g, "--")}`;
  const repoDir = path.join(hfHome, "hub", repoDirName);
  if (!existsSync(repoDir)) return false;
  const stack = [repoDir];
  let visited = 0;
  while (stack.length && visited < 4000) {
    const current = stack.pop() as string;
    let entries: string[];
    try {
      entries = readdirSync(current);
    } catch {
      continue;
    }
    for (const entry of entries) {
      visited += 1;
      const full = path.join(current, entry);
      let st;
      try {
        st = statSync(full);
      } catch {
        continue;
      }
      if (st.isDirectory()) stack.push(full);
      else if (entry === "model.safetensors" && st.size > 100 * 1024 * 1024) return true;
    }
  }
  return false;
}

function logNotice(logFile: string, message: string): void {
  try {
    appendFileSync(logFile, `\n[${new Date().toISOString()}] ${message}\n`, "utf8");
  } catch {
    // Logging must not hide the real error.
  }
}

function dockerlessEnv(extra: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return { ...process.env, ...extra };
}

async function downloadToFile(
  url: string,
  dest: string,
  expectedSha256: string | undefined,
  label: string,
  progress: ProgressReporter,
  signal?: AbortSignal,
): Promise<void> {
  await progress.update(`Downloading ${label}`, {}, true);
  const response = await fetch(url, {
    redirect: "follow",
    headers: { "User-Agent": "opencode-mapperatorinator/0.1.0" },
    signal,
  }).catch((error) => {
    if (signal?.aborted) throw new Error(`Cancelled while downloading ${label}.`);
    throw new Error(`Failed to download ${label} from ${url}: ${error instanceof Error ? error.message : String(error)}`);
  });
  if (!response.ok) {
    throw new Error(`Failed to download ${label}: HTTP ${response.status} ${response.statusText} (${url})`);
  }
  const totalHeader = Number(response.headers.get("content-length") || "0");
  const reader = response.body?.getReader();
  if (!reader) {
    const buffer = Buffer.from(await response.arrayBuffer());
    writeFileSync(dest, buffer);
  } else {
    const chunks: Uint8Array[] = [];
    let received = 0;
    let lastProgress = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        received += value.length;
        const now = Date.now();
        if (now - lastProgress > 1500) {
          lastProgress = now;
          const pct = totalHeader > 0 ? ` ${Math.round((received / totalHeader) * 100)}%` : "";
          await progress.update(`Downloading ${label}${pct}`, { bytes: received });
        }
      }
    }
    writeFileSync(dest, Buffer.concat(chunks.map((c) => Buffer.from(c))));
  }
  if (expectedSha256) {
    const actual = createHash("sha256").update(readFileSync(dest)).digest("hex");
    if (actual.toLowerCase() !== expectedSha256.toLowerCase()) {
      removeIfExists(dest);
      throw new Error(
        `Checksum mismatch for ${label}: expected ${expectedSha256}, got ${actual}. The download was discarded.`,
      );
    }
  }
}

function extractBinaryFromZip(archivePath: string, binaryNames: string[], destPath: string): void {
  const files = unzipSync(new Uint8Array(readFileSync(archivePath)));
  const wanted = new Set(binaryNames.map((n) => n.toLowerCase()));
  for (const [entryName, data] of Object.entries(files)) {
    const base = path.basename(entryName).toLowerCase();
    if (wanted.has(base)) {
      ensureDir(path.dirname(destPath));
      writeFileSync(destPath, Buffer.from(data));
      if (process.platform !== "win32") chmodSync(destPath, 0o755);
      return;
    }
  }
  throw new Error(`Archive ${archivePath} did not contain any of: ${binaryNames.join(", ")}`);
}

function walkFind(root: string, predicate: (fullPath: string, name: string) => boolean): string | undefined {
  const stack = [root];
  while (stack.length) {
    const current = stack.pop() as string;
    let entries;
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (predicate(full, entry.name)) return full;
    }
  }
  return undefined;
}

async function runToolVersion(command: string, args: string[]): Promise<string | undefined> {
  const result = await runCommand({ command, args, timeoutMs: 15000 });
  if (result.code !== 0) return undefined;
  return (result.stdout || result.stderr).trim().split(/\r?\n/)[0];
}

function versionMatches(line: string | undefined, version: string): boolean {
  if (!line) return false;
  const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|\\s|v)${escaped}(?:\\s|$)`).test(line);
}

function uvEnv(layout: RuntimeLayout): NodeJS.ProcessEnv {
  return dockerlessEnv({
    UV_PYTHON_INSTALL_DIR: layout.pythonInstallDir,
    UV_CACHE_DIR: layout.uvCacheDir,
    UV_PYTHON_PREFERENCE: "only-managed",
    UV_NO_CONFIG: "1",
    PYTHONUTF8: "1",
    PYTHONIOENCODING: "utf-8",
  });
}

interface SetupContext {
  layout: RuntimeLayout;
  manifest: RuntimeManifest;
  progress: ProgressReporter;
  signal?: AbortSignal;
  logPath: string;
  envCheck: EnvironmentCheck;
}

async function runSetupStep(
  ctx: SetupContext,
  stage: string,
  command: string,
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number } = {},
): Promise<void> {
  await ctx.progress.update(stage, {}, true);
  logNotice(ctx.logPath, `STEP: ${stage}`);
  const result = await runCommand({
    command,
    args,
    cwd: options.cwd,
    env: options.env ?? process.env,
    signal: ctx.signal,
    logFile: ctx.logPath,
    timeoutMs: options.timeoutMs,
  });
  if (result.cancelled) throw new RuntimeSetupError("Setup was cancelled.", ctx.logPath);
  if (result.timedOut) {
    throw new RuntimeSetupError(
      `Setup timed out during: ${stage}.`,
      ctx.logPath,
      tailLines(result.combinedTail, 10),
    );
  }
  if (result.spawnError || result.code !== 0) {
    const detail = tailLines(result.combinedTail || result.spawnError || "", 12);
    throw new RuntimeSetupError(
      `Setup failed during: ${stage}.${detail ? `\n${detail}` : ""}`,
      ctx.logPath,
      detail,
    );
  }
}

async function ensureUv(ctx: SetupContext): Promise<string> {
  const { layout, manifest } = ctx;
  const current = existsSync(layout.uvPath) ? await runToolVersion(layout.uvPath, ["--version"]) : undefined;
  if (versionMatches(current, manifest.uv.version)) return layout.uvPath;

  const asset = manifest.uv.assets[platformKey()];
  if (!asset) throw new RuntimeSetupError(`No pinned uv download for ${platformKey()}.`, ctx.logPath);
  await ctx.progress.update(`Installing uv ${manifest.uv.version}`, {}, true);
  logNotice(ctx.logPath, `Installing uv ${manifest.uv.version} from ${asset.url}`);
  const archivePath = path.join(layout.toolsDir, `uv-${manifest.uv.version}.download`);
  ensureDir(layout.toolsDir);
  await downloadToFile(asset.url, archivePath, asset.sha256, `uv ${manifest.uv.version}`, ctx.progress, ctx.signal);

  if (process.platform === "win32") {
    extractBinaryFromZip(archivePath, ["uv.exe"], layout.uvPath);
  } else if (asset.archive === "zip") {
    extractBinaryFromZip(archivePath, ["uv"], layout.uvPath);
  } else {
    const tempDir = path.join(layout.toolsDir, `uv-extract-${Date.now()}`);
    ensureDir(tempDir);
    const tar = ctx.envCheck.tar ?? "tar";
    const result = await runCommand({ command: tar, args: ["-xzf", archivePath, "-C", tempDir], signal: ctx.signal, timeoutMs: 120000 });
    if (result.code !== 0) {
      throw new RuntimeSetupError(`Could not extract uv archive: ${tailLines(result.stderr || result.combinedTail, 6)}`, ctx.logPath);
    }
    const found = walkFind(tempDir, (_full, name) => name === "uv");
    if (!found) throw new RuntimeSetupError("uv binary was not found inside its archive.", ctx.logPath);
    ensureDir(path.dirname(layout.uvPath));
    renameSync(found, layout.uvPath);
    chmodSync(layout.uvPath, 0o755);
    removeIfExists(tempDir);
  }
  removeIfExists(archivePath);
  const installed = await runToolVersion(layout.uvPath, ["--version"]);
  if (!versionMatches(installed, manifest.uv.version)) {
    throw new RuntimeSetupError(`uv installation check failed (got: ${installed ?? "no output"}).`, ctx.logPath);
  }
  return layout.uvPath;
}

async function ensureDeno(ctx: SetupContext): Promise<string> {
  const { layout, manifest } = ctx;
  const current = existsSync(layout.denoPath) ? await runToolVersion(layout.denoPath, ["--version"]) : undefined;
  if (versionMatches(current, manifest.deno.version)) return layout.denoPath;

  const asset = manifest.deno.assets[platformKey()];
  if (!asset) throw new RuntimeSetupError(`No pinned Deno download for ${platformKey()}.`, ctx.logPath);
  await ctx.progress.update(`Installing Deno ${manifest.deno.version}`, {}, true);
  logNotice(ctx.logPath, `Installing Deno ${manifest.deno.version} from ${asset.url}`);
  const archivePath = path.join(layout.toolsDir, `deno-${manifest.deno.version}.download`);
  ensureDir(layout.toolsDir);
  await downloadToFile(asset.url, archivePath, asset.sha256, `Deno ${manifest.deno.version}`, ctx.progress, ctx.signal);
  extractBinaryFromZip(
    archivePath,
    process.platform === "win32" ? ["deno.exe"] : ["deno"],
    layout.denoPath,
  );
  removeIfExists(archivePath);
  const installed = await runToolVersion(layout.denoPath, ["--version"]);
  if (!versionMatches(installed, manifest.deno.version)) {
    throw new RuntimeSetupError(`Deno installation check failed (got: ${installed ?? "no output"}).`, ctx.logPath);
  }
  return layout.denoPath;
}

async function ensureMapperatorinatorSource(ctx: SetupContext, force: boolean): Promise<void> {
  const { layout, manifest } = ctx;
  const markerPath = path.join(layout.mapperatorinatorDir, ".opencode-commit");
  const marker = existsSync(markerPath) ? readFileSync(markerPath, "utf8").trim() : "";
  const inference = path.join(layout.mapperatorinatorDir, "inference.py");
  if (!force && marker === manifest.mapperatorinator.commit && existsSync(inference)) return;

  await ctx.progress.update("Fetching Mapperatorinator source", {}, true);
  logNotice(ctx.logPath, `Fetching Mapperatorinator ${manifest.mapperatorinator.commit}`);
  const archivePath = path.join(layout.runtimeDir, "mapperatorinator.download.tar.gz");
  await downloadToFile(
    manifest.mapperatorinator.archiveUrl,
    archivePath,
    undefined,
    "Mapperatorinator source",
    ctx.progress,
    ctx.signal,
  );

  const stagingParent = path.join(layout.runtimeDir, `.staging-${Date.now()}`);
  ensureDir(stagingParent);
  const tar = ctx.envCheck.tar ?? "tar";
  const result = await runCommand({
    command: tar,
    args: ["-xzf", archivePath, "-C", stagingParent],
    signal: ctx.signal,
    logFile: ctx.logPath,
    timeoutMs: 120000,
  });
  if (result.cancelled) throw new RuntimeSetupError("Setup was cancelled.", ctx.logPath);
  if (result.code !== 0) {
    throw new RuntimeSetupError(`Could not extract Mapperatorinator source: ${tailLines(result.stderr || result.combinedTail, 8)}`, ctx.logPath);
  }
  let extracted = "";
  try {
    extracted = readdirSync(stagingParent).map((name) => path.join(stagingParent, name)).find((p) => existsSync(path.join(p, "inference.py"))) ?? "";
  } catch {
    extracted = "";
  }
  if (!extracted) {
    throw new RuntimeSetupError("The Mapperatorinator archive did not contain inference.py as expected.", ctx.logPath);
  }
  writeTextFile(path.join(extracted, ".opencode-commit"), `${manifest.mapperatorinator.commit}\n`);

  const backup = `${layout.mapperatorinatorDir}.old-${Date.now()}`;
  let hadOld = false;
  if (existsSync(layout.mapperatorinatorDir)) {
    renameSync(layout.mapperatorinatorDir, backup);
    hadOld = true;
  }
  try {
    renameSync(extracted, layout.mapperatorinatorDir);
  } catch (error) {
    if (hadOld && !existsSync(layout.mapperatorinatorDir)) renameSync(backup, layout.mapperatorinatorDir);
    removeIfExists(stagingParent);
    removeIfExists(archivePath);
    throw new RuntimeSetupError(`Could not move Mapperatorinator into place: ${error instanceof Error ? error.message : String(error)}`, ctx.logPath);
  }
  if (hadOld) removeIfExists(backup);
  removeIfExists(stagingParent);
  removeIfExists(archivePath);
}

function writeConstraintsFile(layout: RuntimeLayout, manifest: RuntimeManifest, backend: GpuBackend): string {
  const torchConfig = manifest.torch.backends[backend];
  if (!torchConfig) {
    throw new RuntimeSetupError(`The runtime manifest has no PyTorch configuration for the ${backend} backend.`);
  }
  const suffix = torchConfig.localVersion;
  const constraintsPath = path.join(layout.runtimeDir, "torch-constraints.txt");
  writeTextFile(
    constraintsPath,
    `torch==${manifest.torch.version}+${suffix}\ntorchaudio==${manifest.torch.torchaudioVersion}+${suffix}\n`,
  );
  return constraintsPath;
}

async function installTorchAndRequirements(ctx: SetupContext, uv: string): Promise<void> {
  const { layout, manifest } = ctx;
  const backend = ctx.envCheck.gpuBackend ?? "cuda";
  const torchConfig = manifest.torch.backends[backend];
  if (!torchConfig) {
    throw new RuntimeSetupError(`The runtime manifest has no PyTorch configuration for the ${backend} backend.`, ctx.logPath);
  }
  const label = backendLabel(backend);
  const env = uvEnv(layout);
  const torchSpec = `torch==${manifest.torch.version}`;
  const torchaudioSpec = `torchaudio==${manifest.torch.torchaudioVersion}`;

  await runSetupStep(
    ctx,
    `Installing PyTorch with ${label} support`,
    uv,
    ["pip", "install", "--python", layout.pythonPath, torchSpec, torchaudioSpec, "--index-url", torchConfig.indexUrl],
    { env, timeoutMs: 30 * 60 * 1000 },
  );

  const constraints = writeConstraintsFile(layout, manifest, backend);
  const requirements = path.join(layout.mapperatorinatorDir, "requirements.txt");
  const logStart = `\n[${new Date().toISOString()}] STEP: Installing Mapperatorinator requirements\n`;
  appendFileSync(ctx.logPath, logStart, "utf8");
  await ctx.progress.update("Installing Mapperatorinator dependencies", {}, true);
  const installResult = await runCommand({
    command: uv,
    args: ["pip", "install", "--python", layout.pythonPath, "-r", requirements, "-c", constraints],
    cwd: layout.mapperatorinatorDir,
    env,
    signal: ctx.signal,
    logFile: ctx.logPath,
    timeoutMs: 45 * 60 * 1000,
  });
  if (installResult.cancelled) throw new RuntimeSetupError("Setup was cancelled.", ctx.logPath);
  if (installResult.code !== 0) {
    // uv versions differ in how they treat local-version constraints. Fall back to installing the
    // requirements normally, then force the matching wheels into place so the final environment is correct.
    logNotice(
      ctx.logPath,
      `Requirements install with ${label} constraints failed; retrying without constraints and reinstalling ${label} wheels.`,
    );
    await runSetupStep(
      ctx,
      "Installing Mapperatorinator dependencies (retry)",
      uv,
      ["pip", "install", "--python", layout.pythonPath, "-r", requirements],
      { cwd: layout.mapperatorinatorDir, env, timeoutMs: 45 * 60 * 1000 },
    );
    await runSetupStep(
      ctx,
      `Reinstalling PyTorch ${label} wheels`,
      uv,
      ["pip", "install", "--python", layout.pythonPath, "--reinstall", torchSpec, torchaudioSpec, "--index-url", torchConfig.indexUrl],
      { env, timeoutMs: 30 * 60 * 1000 },
    );
  }
}

function parseMarkerJson<T>(text: string, marker: string): T | undefined {
  const line = text
    .split(/\r?\n/)
    .reverse()
    .find((candidate) => candidate.trim().startsWith(marker));
  if (!line) return undefined;
  try {
    return JSON.parse(line.trim().slice(marker.length)) as T;
  } catch {
    return undefined;
  }
}

interface ProbeResult {
  ok: boolean;
  python: string;
  torch?: string;
  backend?: GpuBackend;
  torchCudaBuild?: string | null;
  torchHipVersion?: string | null;
  torchRocmVersion?: string | null;
  cudaAvailable?: boolean;
  cudaDevice?: string;
  cudaCapability?: string;
  bf16Supported?: boolean;
  devices?: Array<Record<string, unknown>>;
  imports?: Record<string, string>;
  errors?: string[];
}

async function probeRuntime(ctx: SetupContext): Promise<{ probe: ProbeResult; rawOutput: string }> {
  const expectedBackend = ctx.envCheck.gpuBackend;
  const label = backendLabel(expectedBackend);
  await ctx.progress.update(
    expectedBackend === "cpu" ? "Verifying Python imports" : `Verifying ${label} and Python imports`,
    {},
    true,
  );
  logNotice(ctx.logPath, "STEP: Runtime probe");
  const script = path.join(BUNDLED_PYTHON_DIR, "probe_runtime.py");
  const env = runtimePythonEnv(ctx.layout, ctx.envCheck, ctx.manifest);
  const result = await runCommand({
    command: ctx.layout.pythonPath,
    args: ["-X", "utf8", script, "--expected-backend", expectedBackend ?? "auto"],
    cwd: ctx.layout.mapperatorinatorDir,
    env,
    signal: ctx.signal,
    logFile: ctx.logPath,
    timeoutMs: 180000,
  });
  if (result.cancelled) throw new RuntimeSetupError("Setup was cancelled.", ctx.logPath);
  const parsed = parseMarkerJson<ProbeResult>(result.stdout, "PROBE_JSON=");
  if (!parsed) {
    throw new RuntimeSetupError(
      `Runtime verification did not produce a result.${result.stderr ? `\n${tailLines(result.stderr, 10)}` : ""}`,
      ctx.logPath,
    );
  }
  if (!parsed.ok || result.code !== 0) {
    throw new RuntimeSetupError(
      `Runtime verification failed: ${(parsed.errors ?? []).join(" ") || `${label} is unavailable`}`,
      ctx.logPath,
      result.combinedTail,
    );
  }
  return { probe: parsed, rawOutput: result.stdout };
}

type RuntimeEnvCheck = Pick<
  EnvironmentCheck,
  "ffmpeg" | "gpuBackend" | "selectedAmdGpuIndex" | "amdGpuCount"
>;

export function runtimePythonEnv(
  layout: RuntimeLayout,
  envCheck: RuntimeEnvCheck,
  manifest: RuntimeManifest,
): NodeJS.ProcessEnv {
  const ffmpegDir = envCheck.ffmpeg ? path.dirname(envCheck.ffmpeg) : undefined;
  const pathValue = [ffmpegDir, process.env.PATH || process.env.Path || ""].filter(Boolean).join(path.delimiter);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: pathValue,
    HF_HOME: layout.hfHome,
    HF_HUB_DISABLE_TELEMETRY: "1",
    PYTHONUTF8: "1",
    PYTHONIOENCODING: "utf-8",
    PYTHONUNBUFFERED: "1",
    TOKENIZERS_PARALLELISM: "false",
    MPR_MODEL_VERSION: manifest.mapperatorinator.modelVersion,
  };
  if (process.platform === "win32") env.Path = pathValue;
  // On machines with an iGPU and a discrete AMD GPU (or multiple AMD GPUs), pin HIP to the
  // auto-selected device so torch/ROCm ignores unsupported integrated GPUs. An explicit
  // HIP_VISIBLE_DEVICES from the user's environment always wins.
  if (
    envCheck.gpuBackend === "rocm" &&
    envCheck.amdGpuCount !== undefined &&
    envCheck.amdGpuCount > 1 &&
    envCheck.selectedAmdGpuIndex !== undefined &&
    env.HIP_VISIBLE_DEVICES === undefined
  ) {
    env.HIP_VISIBLE_DEVICES = String(envCheck.selectedAmdGpuIndex);
  }
  return env;
}

async function updateYtDlpOnly(
  layout: RuntimeLayout,
  manifest: RuntimeManifest,
  uv: string,
  state: RuntimeState,
  progress: ProgressReporter,
  signal: AbortSignal | undefined,
  logPath: string,
): Promise<RuntimeState> {
  if (!existsSync(layout.ytdlpPythonPath)) {
    throw new RuntimeSetupError("yt-dlp environment is missing. Run osu_setup with repair enabled.", logPath);
  }
  await progress.update("Updating yt-dlp", {}, true);
  const result = await runCommand({
    command: uv,
    args: ["pip", "install", "--python", layout.ytdlpPythonPath, "--upgrade", manifest.ytdlp.spec],
    env: uvEnv(layout),
    signal,
    logFile: logPath,
    timeoutMs: 10 * 60 * 1000,
  });
  if (result.cancelled) throw new RuntimeSetupError("Setup was cancelled.", logPath);
  if (result.code !== 0) {
    throw new RuntimeSetupError(
      `yt-dlp update failed.${result.combinedTail ? `\n${tailLines(result.combinedTail, 10)}` : ""}`,
      logPath,
    );
  }
  const version = (await runToolVersion(layout.ytdlpPath, ["--version"])) ?? state.ytdlpVersion;
  const updated: RuntimeState = {
    ...state,
    ytdlpVersion: version,
    updatedAt: new Date().toISOString(),
  };
  writeJsonAtomic(layout.statePath, updated);
  return updated;
}

export interface SetupResult {
  ok: true;
  alreadyReady: boolean;
  state: RuntimeState;
  logPath: string;
  warnings: string[];
  message: string;
}

export interface SetupOptions {
  config: PluginConfig;
  locationDir: string;
  updateYtDlp?: boolean;
  repair?: boolean;
  signal?: AbortSignal;
  progress?: ProgressFn;
}

export async function setupRuntime(options: SetupOptions): Promise<SetupResult> {
  const manifest = loadManifest();
  const layout = runtimeLayout(options.config.dataDir);
  const progress = new ProgressReporter(options.progress, 900);
  const logPath = path.join(layout.setupLogsDir, `setup-${timestampId()}.log`);
  ensureDir(layout.setupLogsDir);
  ensureDir(layout.runtimeDir);
  logNotice(logPath, `opencode-mapperatorinator setup started (${process.platform}-${process.arch})`);

  let lock;
  try {
    lock = acquireLock(layout.operationLockPath, "setup");
  } catch (error) {
    if (error instanceof LockBusyError) throw new RuntimeSetupError(error.message);
    throw error;
  }

  try {
    const envCheck = checkEnvironment(layout, options.config);
    const readiness = checkRuntimeReady(layout, manifest, envCheck.gpuBackend);
    if (readiness.ready && readiness.state && !options.repair) {
      if (options.updateYtDlp) {
        const uv = await ensureUv({
          layout,
          manifest,
          progress,
          signal: options.signal,
          logPath,
          envCheck,
        });
        const state = await updateYtDlpOnly(layout, manifest, uv, readiness.state, progress, options.signal, logPath);
        await progress.update("yt-dlp updated", {}, true);
        return {
          ok: true,
          alreadyReady: true,
          state,
          logPath,
          warnings: [],
          message: `yt-dlp updated to ${state.ytdlpVersion}. Runtime was already installed.`,
        };
      }
      await progress.update("Runtime already installed", {}, true);
      return {
        ok: true,
        alreadyReady: true,
        state: readiness.state,
        logPath,
        warnings: [],
        message: `Runtime is already installed (${readiness.state.model}, commit ${readiness.state.commit.slice(0, 10)}).`,
      };
    }

    await progress.update("Checking prerequisites", {}, true);
    const fatalEnvIssues = envCheck.issues.filter((issue) => !issue.startsWith("Plugin option "));
    if (fatalEnvIssues.length) {
      throw new RuntimeSetupError(
        `Prerequisites are not satisfied:\n- ${fatalEnvIssues.join("\n- ")}`,
        logPath,
      );
    }
    logNotice(
      logPath,
      `Backend: ${backendLabel(envCheck.gpuBackend)}; GPU: ${envCheck.gpuName ?? "none"}${
        envCheck.gpuArch ? ` (${envCheck.gpuArch})` : ""
      }${envCheck.gpuDriver ? ` driver ${envCheck.gpuDriver}` : ""}; ffmpeg: ${envCheck.ffmpeg}`,
    );

    ensureDir(layout.toolsDir);
    ensureDir(layout.pythonInstallDir);
    ensureDir(layout.uvCacheDir);
    ensureDir(layout.hfHome);
    ensureDir(layout.jobsDir);
    ensureDir(layout.defaultMapsDir);

    const ctx: SetupContext = {
      layout,
      manifest,
      progress,
      signal: options.signal,
      logPath,
      envCheck,
    };

    const uv = await ensureUv(ctx);
    const deno = await ensureDeno(ctx);

    await ensureMapperatorinatorSource(ctx, Boolean(options.repair));

    const pythonVersions = [...new Set([manifest.python.mapperatorinator, manifest.python.ytdlp])];
    await runSetupStep(
      ctx,
      `Installing managed Python ${pythonVersions.join(" and ")}`,
      uv,
      ["python", "install", ...pythonVersions],
      {
        env: uvEnv(layout),
        timeoutMs: 15 * 60 * 1000,
      },
    );

    // Recreate both environments for a deterministic install.
    await runSetupStep(
      ctx,
      `Creating the Mapperatorinator Python ${manifest.python.mapperatorinator} environment`,
      uv,
      ["venv", "--python", manifest.python.mapperatorinator, "--clear", layout.venvDir],
      { env: uvEnv(layout), timeoutMs: 5 * 60 * 1000 },
    );

    await installTorchAndRequirements(ctx, uv);

    await runSetupStep(
      ctx,
      `Creating the yt-dlp Python ${manifest.python.ytdlp} environment`,
      uv,
      ["venv", "--python", manifest.python.ytdlp, "--clear", layout.ytdlpVenvDir],
      { env: uvEnv(layout), timeoutMs: 5 * 60 * 1000 },
    );
    await runSetupStep(
      ctx,
      "Installing yt-dlp and YouTube JS support",
      uv,
      ["pip", "install", "--python", layout.ytdlpPythonPath, "--upgrade", manifest.ytdlp.spec],
      { env: uvEnv(layout), timeoutMs: 10 * 60 * 1000 },
    );

    const { probe } = await probeRuntime(ctx);
    const ytdlpVersion = (await runToolVersion(layout.ytdlpPath, ["--version"])) ?? "unknown";
    const uvVersion = (await runToolVersion(layout.uvPath, ["--version"])) ?? uv;
    const denoVersion = (await runToolVersion(layout.denoPath, ["--version"])) ?? deno;

    const now = new Date().toISOString();
    const backend = probe.backend ?? envCheck.gpuBackend ?? "cuda";
    const state: RuntimeState = {
      schemaVersion: 1,
      manifestSchemaVersion: manifest.schemaVersion,
      commit: manifest.mapperatorinator.commit,
      model: manifest.mapperatorinator.model,
      gpuBackend: backend,
      installedAt: now,
      updatedAt: now,
      uvVersion,
      denoVersion,
      pythonVersion: probe.python,
      torch: probe.torch ?? "unknown",
      torchCudaBuild: probe.torchCudaBuild ?? null,
      torchHipVersion: probe.torchHipVersion ?? null,
      torchRocmVersion: probe.torchRocmVersion ?? null,
      cudaDevice: probe.cudaDevice ?? envCheck.gpuName ?? null,
      cudaCapability: probe.cudaCapability,
      bf16Supported: probe.bf16Supported,
      ytdlpVersion,
      imports: probe.imports,
    };
    writeJsonAtomic(layout.statePath, state);
    logNotice(
      logPath,
      `Setup completed successfully: ${JSON.stringify({
        torch: state.torch,
        backend: state.gpuBackend,
        device: state.cudaDevice,
        ytdlp: ytdlpVersion,
      })}`,
    );
    await progress.update("Runtime installed and verified", {}, true);
    const deviceLabel = state.cudaDevice ?? (backend === "cpu" ? "CPU" : `${backendLabel(backend)} GPU`);
    return {
      ok: true,
      alreadyReady: false,
      state,
      logPath,
      warnings: [],
      message:
        `Runtime installed and verified. PyTorch ${state.torch} (${runtimeBuildLabel(state)}) on ${deviceLabel} using ${state.pythonVersion}; yt-dlp ${state.ytdlpVersion}. ` +
        `Model weights (~${manifest.mapperatorinator.model}) are downloaded on first generation.`,
    };
  } catch (error) {
    const base = error instanceof RuntimeSetupError ? error : new RuntimeSetupError(error instanceof Error ? error.message : String(error), logPath);
    logNotice(logPath, `Setup failed: ${base.message}`);
    throw base;
  } finally {
    lock.release();
  }
}

export interface RuntimeStatus {
  ready: boolean;
  reason?: string;
  state?: RuntimeState;
  paths: {
    dataDir: string;
    runtimeDir: string;
    mapperatorinatorDir: string;
    preferencesPath: string;
    mapsDir: string;
    setupLogsDir: string;
    hfHome: string;
  };
  modelsCached: boolean;
  environment: EnvironmentCheck;
  requirements: {
    runtimeInstall: boolean;
    runtimeInstallNote: string;
  };
}

export function runtimeBuildLabel(state: RuntimeState): string {
  const backend = inferRuntimeBackend(state);
  if (backend === "cuda") return `CUDA ${state.torchCudaBuild ?? "?"}`;
  if (backend === "rocm") return `ROCm ${state.torchRocmVersion ?? state.torchHipVersion ?? "?"}`;
  if (backend === "cpu") return "CPU";
  return "unknown backend";
}

export function getRuntimeStatus(config: PluginConfig): RuntimeStatus {
  const manifest = loadManifest();
  const layout = runtimeLayout(config.dataDir);
  const environment = checkEnvironment(layout, config);
  const readiness = checkRuntimeReady(layout, manifest, environment.gpuBackend);
  const modelsCached = isModelCached(layout.hfHome, manifest.mapperatorinator.model);
  const backendNote = environment.gpuBackend ? ` for the ${backendLabel(environment.gpuBackend)} backend` : "";
  return {
    ready: readiness.ready,
    reason: readiness.reason,
    state: readiness.state,
    paths: {
      dataDir: layout.dataDir,
      runtimeDir: layout.runtimeDir,
      mapperatorinatorDir: layout.mapperatorinatorDir,
      preferencesPath: layout.preferencesPath,
      mapsDir: layout.defaultMapsDir,
      setupLogsDir: layout.setupLogsDir,
      hfHome: layout.hfHome,
    },
    modelsCached,
    environment,
    requirements: {
      runtimeInstall: !readiness.ready,
      runtimeInstallNote: readiness.ready
        ? "Runtime installed. First generation downloads ~1.7 GB of model weights if they are not cached."
        : `Runtime is not installed. Call osu_setup to install Python ${manifest.python.mapperatorinator}, PyTorch${backendNote}, Mapperatorinator, yt-dlp and Deno.`,
    },
  };
}

export { uvEnv, logNotice };
