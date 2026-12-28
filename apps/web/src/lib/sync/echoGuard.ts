export type GuardedAction = 'play' | 'pause' | 'seek' | 'load';

type SuppressionWindow = {
  untilMs: number;
  targetSec?: number;
};

const DEFAULT_TTL_MS: Record<GuardedAction, number> = {
  play: 800,
  pause: 800,
  seek: 1_200,
  load: 1_500,
};

export class EchoGuard {
  readonly #nowFn: () => number;
  readonly #windows = new Map<GuardedAction, SuppressionWindow>();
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
    const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS[kind];
    this.#windows.set(kind, {
      untilMs: this.#nowFn() + ttlMs,
      targetSec: options.targetSec,
    });
  }

  shouldSuppress(kind: 'play' | 'pause' | 'seek', currentTimeSec?: number): boolean {
    if (this.#applyingDepth > 0) return true;

    const now = this.#nowFn();
    const loadWindow = this.#windows.get('load');
    if (loadWindow && now <= loadWindow.untilMs) {
      return true;
    }

    const win = this.#windows.get(kind);
    if (!win) return false;
    if (now > win.untilMs) {
      this.#windows.delete(kind);
      return false;
    }

    if (
      kind === 'seek' &&
      win.targetSec !== undefined &&
      currentTimeSec !== undefined
    ) {
      // Allow genuine user scrubs that land far away from our programmatic seek target.
      if (Math.abs(currentTimeSec - win.targetSec) > 1.5) {
        return false;
      }
    }

    return true;
  }

  reset(): void {
    this.#windows.clear();
    this.#applyingDepth = 0;
  }
}
