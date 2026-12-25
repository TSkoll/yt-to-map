import { accessSync, constants as fsConstants, existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

export type GpuBackend = "cuda" | "rocm" | "cpu";
export type GpuBackendPreference = "auto" | GpuBackend;

export const GPU_BACKENDS: readonly GpuBackend[] = ["cuda", "rocm", "cpu"];
export const GPU_BACKEND_PREFERENCES: readonly GpuBackendPreference[] = ["auto", ...GPU_BACKENDS];

export function isGpuBackend(value: unknown): value is GpuBackend {
  return value === "cuda" || value === "rocm" || value === "cpu";
}

export function isGpuBackendPreference(value: unknown): value is GpuBackendPreference {
  return value === "auto" || isGpuBackend(value);
}

export const KFD_TOPOLOGY_DIR = "/sys/class/kfd/kfd/topology/nodes";
export const DRM_SYSFS_DIR = "/sys/class/drm";
export const KFD_DEVICE_PATH = "/dev/kfd";
/** AMD PCI vendor ID (0x1002). KFD reports it in decimal as 4098. */
export const AMD_VENDOR_ID = 0x1002;

export interface AmdGpuInfo {
  nodeId: number;
  vendorId: number;
  deviceId: number;
  gfxTargetVersion: number;
  /** Decoded LLVM target, e.g. gfx1200. */
  arch: string;
  simdCount: number;
  /** DRM render node minor from KFD ({@code /dev/dri/renderD<minor>}). */
  drmRenderMinor?: number;
  /** Dedicated VRAM reported by amdgpu sysfs, when available. */
  vramBytes?: number;
  /** Largest KFD memory bank size, used as a fallback when DRM sysfs is unavailable. */
  memBankBytes?: number;
}

export interface AmdGpuSelection {
  gpu: AmdGpuInfo;
  /** Position in the KFD/HIP device enumeration (sorted by KFD node id). */
  index: number;
  count: number;
}

export interface AmdDetection {
  available: boolean;
  reason?: string;
  gpus: AmdGpuInfo[];
  selection?: AmdGpuSelection;
}

export interface AmdDetectionPaths {
  topologyDir?: string;
  drmDir?: string;
  kfdDevicePath?: string;
  renderDeviceDir?: string;
}

/**
 * Decode the numeric KFD {@code gfx_target_version} property into an LLVM target name.
 * Examples: 120000 -> gfx1200, 100306 -> gfx1036, 90010 -> gfx90a.
 */
export function decodeGfxTargetVersion(version: number): string {
  if (!Number.isFinite(version) || version <= 0) return "unknown";
  const major = Math.floor(version / 10000);
  const minor = Math.floor((version % 10000) / 100);
  const stepping = version % 100;
  const steppingText = stepping > 9 ? stepping.toString(16) : String(stepping);
  return `gfx${major}${minor}${steppingText}`;
}

export function parseKfdProperties(text: string): Record<string, number> {
  const values: Record<string, number> = {};
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const separator = trimmed.search(/\s/);
    if (separator < 0) continue;
    const key = trimmed.slice(0, separator);
    const raw = trimmed.slice(separator + 1).trim();
    const value = Number(raw);
    if (Number.isFinite(value)) values[key] = value;
  }
  return values;
}

function readNumberFile(filePath: string): number | undefined {
  try {
    const text = readFileSync(filePath, "utf8").trim();
    const value = Number(text);
    return Number.isFinite(value) && value >= 0 ? value : undefined;
  } catch {
    return undefined;
  }
}

function readMemBankBytes(nodeDir: string): number | undefined {
  const banksDir = path.join(nodeDir, "mem_banks");
  let entries: string[];
  try {
    entries = readdirSync(banksDir);
  } catch {
    return undefined;
  }
  let largest: number | undefined;
  for (const entry of entries) {
    const propsPath = path.join(banksDir, entry, "properties");
    try {
      const props = parseKfdProperties(readFileSync(propsPath, "utf8"));
      // heap_type 1 is VRAM (or the shared VRAM aperture on APUs).
      if (props.heap_type !== undefined && props.heap_type !== 1) continue;
      const size = props.size_in_bytes;
      if (size !== undefined && (largest === undefined || size > largest)) largest = size;
    } catch {
      // Ignore unreadable banks.
    }
  }
  return largest;
}

/**
 * Read AMD compute GPUs from the Linux KFD topology. Returns an empty array on systems without
 * KFD, without AMD GPUs, or when the topology is unreadable.
 */
export function readAmdGpus(topologyDir = KFD_TOPOLOGY_DIR, drmDir = DRM_SYSFS_DIR): AmdGpuInfo[] {
  let entries: string[];
  try {
    entries = readdirSync(topologyDir);
  } catch {
    return [];
  }

  const gpus: AmdGpuInfo[] = [];
  for (const entry of entries) {
    if (!/^\d+$/.test(entry)) continue;
    const nodeDir = path.join(topologyDir, entry);
    let props: Record<string, number>;
    try {
      props = parseKfdProperties(readFileSync(path.join(nodeDir, "properties"), "utf8"));
    } catch {
      continue;
    }
    const vendorId = props.vendor_id ?? 0;
    const simdCount = props.simd_count ?? 0;
    const gfxTargetVersion = props.gfx_target_version ?? 0;
    if (vendorId !== AMD_VENDOR_ID || simdCount <= 0 || gfxTargetVersion <= 0) continue;

    const minor = props.drm_render_minor;
    const drmRenderMinor = minor !== undefined && Number.isInteger(minor) && minor > 0 ? minor : undefined;
    const vramBytes =
      drmRenderMinor !== undefined
        ? readNumberFile(path.join(drmDir, `renderD${drmRenderMinor}`, "device", "mem_info_vram_total"))
        : undefined;
    const memBankBytes = readMemBankBytes(nodeDir);

    gpus.push({
      nodeId: Number(entry),
      vendorId,
      deviceId: props.device_id ?? 0,
      gfxTargetVersion,
      arch: decodeGfxTargetVersion(gfxTargetVersion),
      simdCount,
      ...(drmRenderMinor !== undefined ? { drmRenderMinor } : {}),
      ...(vramBytes !== undefined ? { vramBytes } : {}),
      ...(memBankBytes !== undefined ? { memBankBytes } : {}),
    });
  }
  gpus.sort((a, b) => a.nodeId - b.nodeId);
  return gpus;
}

function gpuMemoryWeight(gpu: AmdGpuInfo): number {
  return gpu.vramBytes ?? gpu.memBankBytes ?? 0;
}

/**
 * Pick the preferred AMD GPU: the one with the most dedicated VRAM (discrete GPUs beat APU
 * carve-outs), breaking ties by SIMD count and KFD node order.
 */
export function selectAmdGpu(gpus: AmdGpuInfo[]): AmdGpuSelection | undefined {
  if (!gpus.length) return undefined;
  let best = 0;
  for (let i = 1; i < gpus.length; i++) {
    const currentWeight = gpuMemoryWeight(gpus[i]);
    const bestWeight = gpuMemoryWeight(gpus[best]);
    if (
      currentWeight > bestWeight ||
      (currentWeight === bestWeight && gpus[i].simdCount > gpus[best].simdCount)
    ) {
      best = i;
    }
  }
  return { gpu: gpus[best], index: best, count: gpus.length };
}

function checkDeviceAccess(filePath: string, label: string): string | undefined {
  if (!existsSync(filePath)) return `${label} was not found at ${filePath}.`;
  try {
    accessSync(filePath, fsConstants.R_OK | fsConstants.W_OK);
    return undefined;
  } catch {
    return `${label} at ${filePath} is not readable and writable by this process. Add your user to the render/video groups or fix the device permissions.`;
  }
}

/**
 * Detect whether the local machine can use the ROCm backend. This checks only the Linux kernel
 * interface (amdgpu/KFD); PyTorch's ROCm user-space libraries are installed by the managed runtime.
 */
export function detectAmdGpus(paths: AmdDetectionPaths = {}): AmdDetection {
  const topologyDir = paths.topologyDir ?? KFD_TOPOLOGY_DIR;
  const drmDir = paths.drmDir ?? DRM_SYSFS_DIR;
  const kfdDevicePath = paths.kfdDevicePath ?? KFD_DEVICE_PATH;
  const renderDeviceDir = paths.renderDeviceDir ?? "/dev/dri";

  if (process.platform !== "linux") {
    return { available: false, reason: "AMD ROCm is only supported on Linux.", gpus: [] };
  }

  const kfdIssue = checkDeviceAccess(kfdDevicePath, "KFD device");
  if (kfdIssue) return { available: false, reason: kfdIssue, gpus: [] };

  const gpus = readAmdGpus(topologyDir, drmDir);
  if (!gpus.length) {
    return {
      available: false,
      reason: `No AMD compute GPUs were found in KFD topology (${topologyDir}).`,
      gpus: [],
    };
  }

  const selection = selectAmdGpu(gpus);
  const selected = selection?.gpu;
  if (selected?.drmRenderMinor !== undefined) {
    const renderIssue = checkDeviceAccess(
      path.join(renderDeviceDir, `renderD${selected.drmRenderMinor}`),
      "DRM render node",
    );
    if (renderIssue) return { available: false, reason: renderIssue, gpus };
  }

  return { available: true, gpus, selection };
}
