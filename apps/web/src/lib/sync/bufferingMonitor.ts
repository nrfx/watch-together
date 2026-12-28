export class BufferingMonitor {
  readonly #thresholdMs: number;
  readonly #onStateChange: (isBuffering: boolean) => void;

  #timer: ReturnType<typeof setTimeout> | null = null;
  #reported = false;

  constructor(
    onStateChange: (isBuffering: boolean) => void,
    thresholdMs: number = 1_500,
  ) {
    this.#onStateChange = onStateChange;
    this.#thresholdMs = thresholdMs;
  }

  update(isBuffering: boolean): void {
    if (isBuffering) {
      if (this.#reported || this.#timer !== null) return;
      this.#timer = setTimeout(() => {
        this.#timer = null;
        this.#reported = true;
        this.#onStateChange(true);
      }, this.#thresholdMs);
      return;
    }

    if (this.#timer !== null) {
      clearTimeout(this.#timer);
      this.#timer = null;
    }
    if (this.#reported) {
      this.#reported = false;
      this.#onStateChange(false);
    }
  }

  reset(): void {
    if (this.#timer !== null) {
      clearTimeout(this.#timer);
      this.#timer = null;
    }
    if (this.#reported) {
      this.#reported = false;
      this.#onStateChange(false);
    }
  }
}
