export type ProgressFn = (metadata: Readonly<Record<string, unknown>>) => Promise<void> | void;

export class ProgressReporter {
  private lastSent = 0;
  private lastStatus = "";

  constructor(
    private readonly progress: ProgressFn | undefined,
    private readonly throttleMs = 1000,
  ) {}

  async update(status: string, extra: Record<string, unknown> = {}, force = false): Promise<void> {
    if (!this.progress) return;
    const now = Date.now();
    if (!force && status === this.lastStatus && now - this.lastSent < this.throttleMs) return;
    if (!force && now - this.lastSent < this.throttleMs && status.startsWith("Generating")) return;
    this.lastSent = now;
    this.lastStatus = status;
    try {
      await this.progress({ status, ...extra });
    } catch {
      // Progress display failures must not abort actual work.
    }
  }
}

export function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}
