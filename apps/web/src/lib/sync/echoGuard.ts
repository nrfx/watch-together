export type GuardedAction = 'play' | 'pause' | 'seek' | 'load';

type SuppressionWindow = {
  untilMs: number;
};

type PendingSeek = {
  targetSec?: number;
};

const MAX_PENDING_SEEKS = 8;

const DEFAULT_TTL_MS: Record<'play' | 'pause' | 'load', number> = {
  play: 800,
  pause: 800,
  load: 1_500,
};

export class EchoGuard {
  readonly #nowFn: () => number;
  readonly #windows = new Map<'play' | 'pause' | 'load', SuppressionWindow>();
  readonly #pendingSeeks: PendingSeek[] = [];
  #applyingDepth = 0;

  constructor(nowFn: () => number = () => Date.now()) {
    this.#nowFn = nowFn;
  }

  runRemote<T>(fn: () => T): T {
    this.#applyingDepth += 1;
    try {
      return fn();
    } finally {
      this.#applyingDepth -= 1;
    }
  }

  markProgrammatic(
    kind: GuardedAction,
    options: { targetSec?: number; ttlMs?: number } = {},
  ): void {
    if (kind === 'seek') {
      this.#pendingSeeks.push({ targetSec: options.targetSec });
      while (this.#pendingSeeks.length > MAX_PENDING_SEEKS) {
        this.#pendingSeeks.shift();
      }
      return;
    }

    if (kind === 'load') {
      this.#pendingSeeks.length = 0;
    }

    const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS[kind];
    this.#windows.set(kind, {
      untilMs: this.#nowFn() + ttlMs,
    });
  }

  #consumeMatchingSeek(currentTimeSec?: number): boolean {
    if (this.#pendingSeeks.length === 0) return false;
    if (currentTimeSec === undefined) {
      this.#pendingSeeks.shift();
      return true;
    }

    // Match from newest to oldest so coalesced rapid seeks clear superseded entries.
    for (let i = this.#pendingSeeks.length - 1; i >= 0; i -= 1) {
      const entry = this.#pendingSeeks[i];
      if (
        entry &&
        (entry.targetSec === undefined ||
          Math.abs(currentTimeSec - entry.targetSec) <= 1.5)
      ) {
        this.#pendingSeeks.splice(0, i + 1);
        return true;
      }
    }

    // Genuine user scrub landed far from all pending programmatic seeks: abort them.
    this.#pendingSeeks.length = 0;
    return false;
  }

  shouldSuppress(kind: 'play' | 'pause' | 'seek', currentTimeSec?: number): boolean {
    if (this.#applyingDepth > 0) {
      if (kind === 'seek') {
        this.#consumeMatchingSeek(currentTimeSec);
      }
      return true;
    }

    const now = this.#nowFn();
    const loadWindow = this.#windows.get('load');
    if (loadWindow) {
      if (now <= loadWindow.untilMs) {
        return true;
      }
      this.#windows.delete('load');
    }

    if (kind === 'seek') {
      return this.#consumeMatchingSeek(currentTimeSec);
    }

    const win = this.#windows.get(kind);
    if (!win) return false;
    if (now > win.untilMs) {
      this.#windows.delete(kind);
      return false;
    }

    return true;
  }

  clearStaleSeeks(currentTimeSec: number): void {
    if (this.#pendingSeeks.length === 0) return;
    const allFarFromCurrent = this.#pendingSeeks.every(
      (entry) =>
        entry.targetSec !== undefined &&
        Math.abs(currentTimeSec - entry.targetSec) > 2.0,
    );
    if (allFarFromCurrent) {
      this.#pendingSeeks.length = 0;
    }
  }

  reset(): void {
    this.#windows.clear();
    this.#pendingSeeks.length = 0;
    this.#applyingDepth = 0;
  }
}
