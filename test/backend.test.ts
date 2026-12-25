import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, chmodSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadPluginConfig } from "../src/core/config";
import {
  decodeGfxTargetVersion,
  detectAmdGpus,
  parseKfdProperties,
  readAmdGpus,
  selectAmdGpu,
  type AmdGpuInfo,
} from "../src/core/backend";
import { checkRuntimeReady, inferRuntimeBackend, runtimePythonEnv, type RuntimeState } from "../src/core/runtime";
import { loadManifest } from "../src/constants";
import { runtimeLayout } from "../src/util/paths";
import { writeJsonAtomic } from "../src/util/fs";

function tempDir(): string {
  return mkdtempSync(path.join(os.tmpdir(), "opencode-mapperatorinator-backend-"));
}

function writeFile(filePath: string, content: string) {
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, content, "utf8");
}

function makeFakeKfdTree(root: string) {
  const topologyDir = path.join(root, "kfd", "topology", "nodes");
  const drmDir = path.join(root, "drm");
  const kfdDevicePath = path.join(root, "kfd-device");
  const renderDeviceDir = path.join(root, "dri");
  mkdirSync(drmDir, { recursive: true });
  mkdirSync(renderDeviceDir, { recursive: true });
  writeFileSync(kfdDevicePath, "");

  // CPU node (ignored).
  writeFile(
    path.join(topologyDir, "0", "properties"),
    "simd_count 0\ngfx_target_version 0\nvendor_id 0\ndevice_id 0\n",
  );
  // Discrete AMD GPU: gfx1200, 8 GiB VRAM, renderD128.
  writeFile(
    path.join(topologyDir, "1", "properties"),
    [
      "simd_count 64",
      "gfx_target_version 120000",
      "vendor_id 4098",
      "device_id 30096",
      "drm_render_minor 128",
    ].join("\n"),
  );
  writeFile(path.join(topologyDir, "1", "mem_banks", "0", "properties"), "heap_type 1\nsize_in_bytes 8539602944\n");
  writeFile(path.join(drmDir, "renderD128", "device", "mem_info_vram_total"), "8539602944\n");
  // Integrated AMD GPU: gfx1036, small VRAM carve-out, renderD129.
  writeFile(
    path.join(topologyDir, "2", "properties"),
    [
      "simd_count 4",
      "gfx_target_version 100306",
      "vendor_id 4098",
      "device_id 5056",
      "drm_render_minor 129",
    ].join("\n"),
  );
  writeFile(path.join(topologyDir, "2", "mem_banks", "0", "properties"), "heap_type 1\nsize_in_bytes 7893233664\n");
  writeFile(path.join(drmDir, "renderD129", "device", "mem_info_vram_total"), "536870912\n");

  writeFile(path.join(renderDeviceDir, "renderD128"), "");
  writeFile(path.join(renderDeviceDir, "renderD129"), "");
  chmodSync(kfdDevicePath, 0o600);
  return { topologyDir, drmDir, kfdDevicePath, renderDeviceDir };
}

test("KFD gfx_target_version and properties decoding", () => {
  assert.equal(decodeGfxTargetVersion(120000), "gfx1200");
  assert.equal(decodeGfxTargetVersion(100306), "gfx1036");
  assert.equal(decodeGfxTargetVersion(110000), "gfx1100");
  assert.equal(decodeGfxTargetVersion(90010), "gfx90a");
  assert.equal(decodeGfxTargetVersion(0), "unknown");

  const props = parseKfdProperties("simd_count 64\n  vendor_id   4098 \n\nnot-a-line\nbroken nope\n");
  assert.equal(props.simd_count, 64);
  assert.equal(props.vendor_id, 4098);
  assert.equal(props.device_id, undefined);
});

test("AMD KFD detection parses GPUs and selects the discrete GPU", () => {
  const dir = tempDir();
  try {
    const paths = makeFakeKfdTree(dir);
    const gpus = readAmdGpus(paths.topologyDir, paths.drmDir);
    assert.equal(gpus.length, 2);
    assert.deepEqual(
      gpus.map((gpu) => ({ node: gpu.nodeId, arch: gpu.arch, vram: gpu.vramBytes, minor: gpu.drmRenderMinor })),
      [
        { node: 1, arch: "gfx1200", vram: 8539602944, minor: 128 },
        { node: 2, arch: "gfx1036", vram: 536870912, minor: 129 },
      ],
    );

    const selection = selectAmdGpu(gpus);
    assert.ok(selection);
    assert.equal(selection.gpu.nodeId, 1);
    assert.equal(selection.index, 0);
    assert.equal(selection.count, 2);

    if (process.platform === "linux") {
      const detection = detectAmdGpus(paths);
      assert.equal(detection.available, true);
      assert.equal(detection.selection?.gpu.arch, "gfx1200");
      assert.equal(detection.gpus.length, 2);

      // Missing KFD device fails cleanly.
      const missing = detectAmdGpus({ ...paths, kfdDevicePath: path.join(dir, "missing-kfd") });
      assert.equal(missing.available, false);
      assert.match(missing.reason ?? "", /KFD device/);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("AMD GPU selection falls back to memory banks and SIMD count when VRAM sysfs is missing", () => {
  const gpu = (overrides: Partial<AmdGpuInfo>): AmdGpuInfo => ({
    nodeId: 1,
    vendorId: 0x1002,
    deviceId: 0,
    gfxTargetVersion: 120000,
    arch: "gfx1200",
    simdCount: 64,
    ...overrides,
  });
  const first = gpu({ nodeId: 1, memBankBytes: 4 * 1024 ** 3 });
  const second = gpu({ nodeId: 2, memBankBytes: 8 * 1024 ** 3 });
  const selection = selectAmdGpu([first, second]);
  assert.equal(selection?.gpu.nodeId, 2);
  assert.equal(selection?.index, 1);

  const tieA = gpu({ nodeId: 3, vramBytes: 1024, simdCount: 8 });
  const tieB = gpu({ nodeId: 4, vramBytes: 1024, simdCount: 64 });
  assert.equal(selectAmdGpu([tieA, tieB])?.gpu.nodeId, 4);
  assert.equal(selectAmdGpu([]), undefined);
});

test("loadPluginConfig validates gpuBackend", () => {
  const dir = tempDir();
  try {
    const auto = loadPluginConfig({}, dir);
    assert.equal(auto.gpuBackend, "auto");
    for (const value of ["auto", "cuda", "rocm", "cpu"]) {
      const config = loadPluginConfig({ gpuBackend: value }, dir);
      assert.equal(config.gpuBackend, value);
      assert.equal(config.optionIssues.length, 0);
    }
    const invalid = loadPluginConfig({ gpuBackend: "vulkan" }, dir);
    assert.equal(invalid.gpuBackend, "auto");
    assert.ok(invalid.optionIssues.some((issue) => issue.includes("gpuBackend")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("runtime readiness rejects a backend mismatch and infers legacy state backends", () => {
  const dir = tempDir();
  try {
    const manifest = loadManifest();
    const layout = runtimeLayout(dir);
    for (const file of [layout.pythonPath, layout.ytdlpPath, layout.uvPath, layout.denoPath, path.join(layout.mapperatorinatorDir, "inference.py")]) {
      writeFile(file, "fake");
    }
    const base: RuntimeState = {
      schemaVersion: 1,
      manifestSchemaVersion: manifest.schemaVersion,
      commit: manifest.mapperatorinator.commit,
      model: manifest.mapperatorinator.model,
      installedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      uvVersion: "uv test",
      denoVersion: "deno test",
      pythonVersion: "3.13.0",
      torch: "2.10.0+rocm7.0",
      gpuBackend: "rocm",
      torchCudaBuild: null,
      torchHipVersion: "7.0.0",
      torchRocmVersion: "7.0.0",
      cudaDevice: "Fake AMD GPU",
      ytdlpVersion: "test",
    };
    writeJsonAtomic(layout.statePath, base);
    assert.equal(checkRuntimeReady(layout, manifest, "rocm").ready, true);
    assert.equal(checkRuntimeReady(layout, manifest, "cuda").ready, false);
    assert.match(checkRuntimeReady(layout, manifest, "cuda").reason ?? "", /installed for rocm/);

    const legacy: RuntimeState = { ...base, gpuBackend: undefined, torch: "2.10.0+cu130", torchCudaBuild: "13.0", torchHipVersion: undefined, torchRocmVersion: undefined };
    writeJsonAtomic(layout.statePath, legacy);
    assert.equal(inferRuntimeBackend(legacy), "cuda");
    assert.equal(checkRuntimeReady(layout, manifest, "cuda").ready, true);
    assert.equal(checkRuntimeReady(layout, manifest, "rocm").ready, false);

    assert.equal(inferRuntimeBackend({ ...base, torch: "2.10.0" }), "rocm");
    assert.equal(inferRuntimeBackend({ ...base, gpuBackend: "cpu", torch: "2.10.0+cpu", torchHipVersion: null }), "cpu");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("runtimePythonEnv pins the selected AMD GPU via HIP_VISIBLE_DEVICES", () => {
  const dir = tempDir();
  const previous = process.env.HIP_VISIBLE_DEVICES;
  try {
    const layout = runtimeLayout(dir);
    const manifest = loadManifest();
    delete process.env.HIP_VISIBLE_DEVICES;
    const env = runtimePythonEnv(
      layout,
      { ffmpeg: "/usr/bin/ffmpeg", gpuBackend: "rocm", selectedAmdGpuIndex: 1, amdGpuCount: 2 },
      manifest,
    );
    assert.equal(env.HIP_VISIBLE_DEVICES, "1");

    const single = runtimePythonEnv(
      layout,
      { ffmpeg: "/usr/bin/ffmpeg", gpuBackend: "rocm", selectedAmdGpuIndex: 0, amdGpuCount: 1 },
      manifest,
    );
    assert.equal(single.HIP_VISIBLE_DEVICES, undefined);

    process.env.HIP_VISIBLE_DEVICES = "user-choice";
    const inherited = runtimePythonEnv(
      layout,
      { ffmpeg: "/usr/bin/ffmpeg", gpuBackend: "rocm", selectedAmdGpuIndex: 1, amdGpuCount: 2 },
      manifest,
    );
    assert.equal(inherited.HIP_VISIBLE_DEVICES, "user-choice");
  } finally {
    if (previous === undefined) delete process.env.HIP_VISIBLE_DEVICES;
    else process.env.HIP_VISIBLE_DEVICES = previous;
    rmSync(dir, { recursive: true, force: true });
  }
});
