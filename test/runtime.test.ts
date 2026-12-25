import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadManifest } from "../src/constants";
import { checkRuntimeReady, isModelCached, type RuntimeState } from "../src/core/runtime";
import { sanitizePathComponent, slugifyAscii, normalizeTagToken, writeJsonAtomic } from "../src/util/fs";
import { acquireLock, LockBusyError } from "../src/util/lock";
import { runtimeLayout, type RuntimeLayout } from "../src/util/paths";
import { runCommand, stripAnsi, tailLines } from "../src/util/process";

function tempDir(): string {
  return mkdtempSync(path.join(os.tmpdir(), "opencode-mapperatorinator-runtime-"));
}

function createFakeRuntime(layout: RuntimeLayout, stateOverride: Partial<RuntimeState> = {}) {
  const manifest = loadManifest();
  for (const dir of [
    layout.runtimeDir,
    layout.toolsDir,
    path.dirname(layout.pythonPath),
    path.dirname(layout.ytdlpPath),
    layout.mapperatorinatorDir,
  ]) {
    mkdirSync(dir, { recursive: true });
  }
  writeFileSync(layout.pythonPath, "fake");
  writeFileSync(layout.ytdlpPath, "fake");
  writeFileSync(layout.uvPath, "fake");
  writeFileSync(layout.denoPath, "fake");
  writeFileSync(path.join(layout.mapperatorinatorDir, "inference.py"), "# fake\n");
  const state: RuntimeState = {
    schemaVersion: 1,
    manifestSchemaVersion: manifest.schemaVersion,
    commit: manifest.mapperatorinator.commit,
    model: manifest.mapperatorinator.model,
    installedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    uvVersion: "uv test",
    denoVersion: "deno test",
    pythonVersion: "3.13.0",
    torch: "2.10.0+cu130",
    torchCudaBuild: "13.0",
    cudaDevice: "Fake GPU",
    ytdlpVersion: "test",
    ...stateOverride,
  };
  writeJsonAtomic(layout.statePath, state);
  return state;
}

test("runtime manifest pins Python 3.13 and the current runtime schema", () => {
  const manifest = loadManifest();
  assert.equal(manifest.python.mapperatorinator, "3.13");
  assert.equal(manifest.python.ytdlp, "3.13");
  assert.equal(manifest.schemaVersion, 2);
});

test("runtime readiness checks state, commit and required files", () => {
  const dir = tempDir();
  try {
    const manifest = loadManifest();
    const layout = runtimeLayout(dir);
    assert.equal(checkRuntimeReady(layout, manifest).ready, false);

    createFakeRuntime(layout);
    assert.equal(checkRuntimeReady(layout, manifest).ready, true);

    // Missing yt-dlp breaks readiness.
    rmSync(layout.ytdlpPath);
    const missing = checkRuntimeReady(layout, manifest);
    assert.equal(missing.ready, false);
    assert.match(missing.reason ?? "", /yt-dlp/);
    writeFileSync(layout.ytdlpPath, "fake");

    // Wrong commit triggers a reinstall request.
    writeJsonAtomic(layout.statePath, { ...JSON.parse(readFileSync(layout.statePath, "utf8")), commit: "deadbeef" });
    const wrongCommit = checkRuntimeReady(layout, manifest);
    assert.equal(wrongCommit.ready, false);
    assert.match(wrongCommit.reason ?? "", /different Mapperatorinator commit/);

    // Unsupported manifest schema.
    writeJsonAtomic(layout.statePath, { ...JSON.parse(readFileSync(layout.statePath, "utf8")), commit: manifest.mapperatorinator.commit, manifestSchemaVersion: 99 });
    assert.match(checkRuntimeReady(layout, manifest).reason ?? "", /different plugin\/manifest version/);

    // Corrupt state JSON behaves like an uninstalled runtime.
    writeFileSync(layout.statePath, "{ broken");
    assert.match(checkRuntimeReady(layout, manifest).reason ?? "", /not installed/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("model cache detection looks for a large model.safetensors", () => {
  const dir = tempDir();
  try {
    const hf = path.join(dir, "huggingface");
    const modelId = "OliBomby/Mapperatorinator-v32";
    assert.equal(isModelCached(hf, modelId), false);
    const snapshot = path.join(hf, "hub", "models--OliBomby--Mapperatorinator-v32", "snapshots", "abc", "gamemode=0");
    mkdirSync(snapshot, { recursive: true });
    const file = path.join(snapshot, "model.safetensors");
    writeFileSync(file, "small");
    assert.equal(isModelCached(hf, modelId), false);
    truncateSync(file, 101 * 1024 * 1024);
    assert.equal(isModelCached(hf, modelId), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("operation locks are exclusive, reclaim stale locks and release cleanly", () => {
  const dir = tempDir();
  try {
    const lockPath = path.join(dir, "operation.lock");
    const first = acquireLock(lockPath, "setup");
    assert.equal(existsSync(lockPath), true);
    assert.throws(() => acquireLock(lockPath, "generation"), (error: unknown) => {
      assert.ok(error instanceof LockBusyError);
      assert.match(error.message, /already running \(setup/);
      return true;
    });
    first.release();
    assert.equal(existsSync(lockPath), false);
    first.release(); // idempotent

    const second = acquireLock(lockPath, "generation");
    // A lock belonging to a dead PID is reclaimed.
    second.release();
    writeJsonAtomic(lockPath, {
      pid: 2_147_483_646,
      id: "stale",
      label: "crashed job",
      createdAt: new Date().toISOString(),
    });
    const reclaimed = acquireLock(lockPath, "generation");
    assert.equal(reclaimed.info.label, "generation");
    reclaimed.release();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("filename, tag and text helpers are safe", () => {
  assert.equal(sanitizePathComponent('A/B:C*D?E"F<G>H|I'), "A_B_C_D_E_F_G_H_I");
  assert.equal(sanitizePathComponent("  trailing dots...  "), "trailing dots");
  assert.equal(sanitizePathComponent("CON"), "_CON");
  assert.equal(sanitizePathComponent(""), "untitled");
  assert.equal(sanitizePathComponent("fallback", "fallback", 10), "fallback");
  assert.equal(sanitizePathComponent("abcdefghijklmnopqrstuvwxyz", "x", 10), "abcdefghij");
  assert.equal(sanitizePathComponent("日本語の曲名"), "日本語の曲名");
  assert.equal(slugifyAscii("Café déjà vu!"), "cafe-deja-vu");
  assert.equal(normalizeTagToken("  two   words "), "two_words");
  assert.equal(stripAnsi("\u001b[31merror\u001b[0m"), "error");
  assert.equal(tailLines("a\nb\nc\nd", 2), "c\nd");
});

test("runCommand streams lines, writes logs, enforces timeouts and cancels process trees", async () => {
  const dir = tempDir();
  try {
    const log = path.join(dir, "run.log");
    const lines: string[] = [];
    const ok = await runCommand({
      command: process.execPath,
      args: ["-e", "console.log('hello'); console.error('oops'); process.exit(0)"],
      logFile: log,
      onLine: (line, stream) => lines.push(`${stream}:${line}`),
      timeoutMs: 10000,
    });
    assert.equal(ok.code, 0);
    assert.equal(ok.cancelled, false);
    assert.equal(ok.timedOut, false);
    assert.ok(lines.some((line) => line === "stdout:hello"));
    assert.ok(lines.some((line) => line === "stderr:oops"));
    const logText = readFileSync(log, "utf8");
    assert.match(logText, /hello/);
    assert.match(logText, /process exited with code 0/);

    const timeout = await runCommand({
      command: process.execPath,
      args: ["-e", "setTimeout(() => {}, 30000)"],
      timeoutMs: 250,
    });
    assert.equal(timeout.timedOut, true);
    assert.ok(timeout.durationMs < 8000);

    const controller = new AbortController();
    const started = Date.now();
    const pending = runCommand({
      command: process.execPath,
      args: ["-e", "console.log('started'); setTimeout(() => {}, 30000)"],
      signal: controller.signal,
      onLine: (line) => {
        if (line.includes("started")) controller.abort();
      },
    });
    const cancelled = await pending;
    assert.equal(cancelled.cancelled, true);
    assert.ok(Date.now() - started < 8000);

    const spawnError = await runCommand({ command: path.join(dir, "does-not-exist.exe"), args: [] });
    assert.ok(spawnError.spawnError || spawnError.code !== 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
