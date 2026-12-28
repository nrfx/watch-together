export type PingFn = (
  clientSentMs: number,
) => Promise<{ clientSentMs: number; serverMs: number }>;

export type ClockSyncOptions = {
  samples?: number;
  sampleDelayMs?: number;
  intervalMs?: number;
  nowFn?: () => number;
  sleepFn?: (ms: number) => Promise<void>;
  onUpdate?: (offsetMs: number, minRttMs: number) => void;
};

export class ClockSync {
  readonly #pingFn: PingFn;
  readonly #samples: number;
  readonly #sampleDelayMs: number;
  readonly #intervalMs: number;
  readonly #nowFn: () => number;
  readonly #sleepFn: (ms: number) => Promise<void>;
  readonly #onUpdate?: (offsetMs: number, minRttMs: number) => void;

  #offsetMs = 0;
  #minRttMs = 0;
  #timer: ReturnType<typeof setInterval> | null = null;
  #syncInFlight: Promise<{ offsetMs: number; minRttMs: number }> | null = null;

  constructor(pingFn: PingFn, options: ClockSyncOptions = {}) {
    this.#pingFn = pingFn;
    this.#samples = options.samples ?? 5;
    this.#sampleDelayMs = options.sampleDelayMs ?? 40;
    this.#intervalMs = options.intervalMs ?? 30_000;
    this.#nowFn = options.nowFn ?? (() => Date.now());
    this.#sleepFn =
      options.sleepFn ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.#onUpdate = options.onUpdate;
  }

  async syncNow(): Promise<{ offsetMs: number; minRttMs: number }> {
    if (this.#syncInFlight) return this.#syncInFlight;

    this.#syncInFlight = (async () => {
      let bestRtt = Number.POSITIVE_INFINITY;
      let bestOffset = this.#offsetMs;

      for (let i = 0; i < this.#samples; i += 1) {
        const t0 = this.#nowFn();
        try {
          const pong = await this.#pingFn(t0);
          const t1 = this.#nowFn();
          const rtt = Math.max(0, t1 - t0);
          if (rtt < bestRtt) {
            bestRtt = rtt;
            bestOffset = pong.serverMs - (t0 + rtt / 2);
          }
        } catch {
          // Skip transient ping failure; keep best valid sample.
        }
        if (i + 1 < this.#samples && this.#sampleDelayMs > 0) {
          await this.#sleepFn(this.#sampleDelayMs);
        }
      }

      if (Number.isFinite(bestRtt)) {
        this.#offsetMs = bestOffset;
        this.#minRttMs = bestRtt;
        this.#onUpdate?.(this.#offsetMs, this.#minRttMs);
      }

      return { offsetMs: this.#offsetMs, minRttMs: this.#minRttMs };
    })().finally(() => {
      this.#syncInFlight = null;
    });

    return this.#syncInFlight;
  }

  startPeriodic(): void {
    this.stop();
    this.#timer = setInterval(() => {
      void this.syncNow();
    }, this.#intervalMs);
  }

  stop(): void {
    if (this.#timer !== null) {
      clearInterval(this.#timer);
      this.#timer = null;
    }
  }

  serverNowMs(): number {
    return this.#nowFn() + this.#offsetMs;
  }

  getOffsetMs(): number {
    return this.#offsetMs;
  }

  getMinRttMs(): number {
    return this.#minRttMs;
  }
}
