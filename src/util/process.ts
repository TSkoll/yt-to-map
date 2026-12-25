import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createWriteStream, type WriteStream } from "node:fs";
import { ensureDir } from "./fs";
import path from "node:path";

export interface RunOptions {
  command: string;
  args: string[];
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  logFile?: string;
  logHeader?: string;
  onLine?: (line: string, stream: "stdout" | "stderr") => void;
  timeoutMs?: number;
  maxCaptureBytes?: number;
}

export interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
  combinedTail: string;
  cancelled: boolean;
  timedOut: boolean;
  durationMs: number;
  spawnError?: string;
}

export interface RunSyncResult {
  ok: boolean;
  status: number | null;
  stdout: string;
  stderr: string;
  error?: string;
}

const ANSI_RE = /\x1b(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~]|\][^\x07]*(?:\x07|\x1b\\))/g;

export function stripAnsi(input: string): string {
  return input.replace(ANSI_RE, "");
}

export function quoteForDisplay(arg: string): string {
  if (/^[A-Za-z0-9_./:=+@-]+$/.test(arg)) return arg;
  return JSON.stringify(arg);
}

function appendTail(current: string, addition: string, limit: number): string {
  const combined = current + addition;
  if (combined.length <= limit) return combined;
  return combined.slice(combined.length - limit);
}

export function killProcessTree(child: ChildProcess, force = false): void {
  const pid = child.pid;
  if (!pid) return;
  if (process.platform === "win32") {
    try {
      spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], {
        windowsHide: true,
        timeout: 5000,
        stdio: "ignore",
      });
    } catch {
      // Fall back to terminating the direct child below.
    }
    try {
      child.kill();
    } catch {
      // Already gone.
    }
    return;
  }

  try {
    process.kill(-pid, force ? "SIGKILL" : "SIGTERM");
  } catch {
    try {
      child.kill(force ? "SIGKILL" : "SIGTERM");
    } catch {
      // Already gone.
    }
  }
}

/**
 * Run a subprocess without a shell, streaming line-delimited output to a log and callback,
 * and terminating the whole process tree when the AbortSignal fires.
 */
export function runCommand(options: RunOptions): Promise<RunResult> {
  const started = Date.now();
  const maxCaptureBytes = options.maxCaptureBytes ?? 96 * 1024;

  if (options.signal?.aborted) {
    return Promise.resolve({
      code: null,
      stdout: "",
      stderr: "",
      combinedTail: "",
      cancelled: true,
      timedOut: false,
      durationMs: 0,
    });
  }

  let logStream: WriteStream | undefined;
  if (options.logFile) {
    ensureDir(path.dirname(options.logFile));
    logStream = createWriteStream(options.logFile, { flags: "a", encoding: "utf8" });
    // Logging is best-effort and must never crash the host process via an unhandled stream error.
    logStream.on("error", () => undefined);
    logStream.write(`\n[${new Date().toISOString()}] $ ${quoteForDisplay(options.command)} ${options.args
      .map(quoteForDisplay)
      .join(" ")}\n`);
    if (options.logHeader) logStream.write(`${options.logHeader}\n`);
  }

  return new Promise<RunResult>((resolve) => {
    let child: ChildProcess;
    try {
      child = spawn(options.command, options.args, {
        cwd: options.cwd,
        env: options.env ?? process.env,
        shell: false,
        windowsHide: true,
        detached: process.platform !== "win32",
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      logStream?.end();
      resolve({
        code: -1,
        stdout: "",
        stderr: "",
        combinedTail: "",
        cancelled: false,
        timedOut: false,
        durationMs: Date.now() - started,
        spawnError: error instanceof Error ? error.message : String(error),
      });
      return;
    }

    let stdoutTail = "";
    let stderrTail = "";
    let stdoutAll = "";
    let stderrAll = "";
    let cancelled = false;
    let timedOut = false;
    let settled = false;
    let spawnError: string | undefined;
    let forceKillTimer: NodeJS.Timeout | undefined;
    let timeoutTimer: NodeJS.Timeout | undefined;
    const pending: Record<"stdout" | "stderr", string> = { stdout: "", stderr: "" };

    const emitLine = (line: string, stream: "stdout" | "stderr") => {
      logStream?.write(`${line}\n`);
      if (options.onLine) {
        try {
          options.onLine(line, stream);
        } catch {
          // Output consumers must never break process execution.
        }
      }
    };

    const consume = (stream: "stdout" | "stderr", raw: Buffer) => {
      const text = stripAnsi(raw.toString("utf8")).replace(/\r\n/g, "\n");
      pending[stream] += text;
      const parts = pending[stream].split(/\r\n|\n|\r/);
      pending[stream] = parts.pop() ?? "";
      for (const line of parts) emitLine(line, stream);
    };

    const terminate = () => {
      killProcessTree(child, false);
      if (process.platform !== "win32") {
        forceKillTimer = setTimeout(() => killProcessTree(child, true), 2500);
        forceKillTimer.unref?.();
      }
    };

    const onAbort = () => {
      if (settled) return;
      cancelled = true;
      terminate();
    };
    options.signal?.addEventListener("abort", onAbort, { once: true });

    if (options.timeoutMs && options.timeoutMs > 0) {
      timeoutTimer = setTimeout(() => {
        if (settled) return;
        timedOut = true;
        terminate();
      }, options.timeoutMs);
      timeoutTimer.unref?.();
    }

    child.stdout?.on("data", (chunk: Buffer) => {
      stdoutAll = appendTail(stdoutAll, chunk.toString("utf8"), maxCaptureBytes);
      consume("stdout", chunk);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderrAll = appendTail(stderrAll, chunk.toString("utf8"), maxCaptureBytes);
      consume("stderr", chunk);
    });

    child.on("error", (error) => {
      spawnError = error.message;
    });

    child.on("close", (code) => {
      settled = true;
      if (forceKillTimer) clearTimeout(forceKillTimer);
      if (timeoutTimer) clearTimeout(timeoutTimer);
      options.signal?.removeEventListener("abort", onAbort);
      for (const stream of ["stdout", "stderr"] as const) {
        if (pending[stream]) emitLine(pending[stream], stream);
      }
      stdoutTail = stripAnsi(stdoutAll).slice(-maxCaptureBytes);
      stderrTail = stripAnsi(stderrAll).slice(-maxCaptureBytes);
      const combinedTail = `${stderrTail}\n${stdoutTail}`.trim().slice(-maxCaptureBytes);
      const result: RunResult = {
        code: code ?? null,
        stdout: stdoutTail,
        stderr: stderrTail,
        combinedTail,
        cancelled,
        timedOut,
        durationMs: Date.now() - started,
        spawnError,
      };
      const finish = () => resolve(result);
      if (logStream) {
        // Resolve only after the log has been flushed to disk. Callers (and tests) often read the
        // log immediately after awaiting this promise; resolving earlier races on fast systems.
        logStream.once("error", finish);
        logStream.end(
          `[${new Date().toISOString()}] process exited with code ${code ?? "null"}${cancelled ? " (cancelled)" : ""}${timedOut ? " (timed out)" : ""}\n`,
          finish,
        );
      } else {
        finish();
      }
    });
  });
}

export function runCommandSync(command: string, args: string[], timeoutMs = 8000): RunSyncResult {
  try {
    const result = spawnSync(command, args, {
      encoding: "utf8",
      timeout: timeoutMs,
      windowsHide: true,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });
    if (result.error) {
      return {
        ok: false,
        status: result.status,
        stdout: stripAnsi(result.stdout || ""),
        stderr: stripAnsi(result.stderr || ""),
        error: result.error.message,
      };
    }
    return {
      ok: result.status === 0,
      status: result.status,
      stdout: stripAnsi(result.stdout || "").trim(),
      stderr: stripAnsi(result.stderr || "").trim(),
    };
  } catch (error) {
    return {
      ok: false,
      status: null,
      stdout: "",
      stderr: "",
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export function tailLines(text: string, count = 12, maxLineLength = 240): string {
  const lines = text
    .split(/\r?\n/)
    .map((line) => stripAnsi(line).trim())
    .filter(Boolean);
  return lines
    .slice(-count)
    .map((line) => (line.length > maxLineLength ? `${line.slice(0, maxLineLength)}…` : line))
    .join("\n");
}
