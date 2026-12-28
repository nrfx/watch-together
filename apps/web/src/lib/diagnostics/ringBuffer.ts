export class RingBuffer<T> {
  readonly #capacity: number;
  readonly #items: Array<T | undefined>;
  #head = 0;
  #size = 0;
  #totalPushed = 0;

  constructor(capacity: number) {
    if (!Number.isInteger(capacity) || capacity <= 0) {
      throw new RangeError('RingBuffer capacity must be a positive integer.');
    }
    this.#capacity = capacity;
    this.#items = new Array<T | undefined>(capacity);
  }

  get capacity(): number {
    return this.#capacity;
  }

  get size(): number {
    return this.#size;
  }

  get totalPushed(): number {
    return this.#totalPushed;
  }

  get droppedCount(): number {
    return Math.max(0, this.#totalPushed - this.#capacity);
  }

  push(item: T): void {
    this.#items[this.#head] = item;
    this.#head = (this.#head + 1) % this.#capacity;
    if (this.#size < this.#capacity) {
      this.#size += 1;
    }
    this.#totalPushed += 1;
  }

  latest(): T | null {
    if (this.#size === 0) return null;
    const index = (this.#head - 1 + this.#capacity) % this.#capacity;
    const item = this.#items[index];
    return item !== undefined ? item : null;
  }

  toArray(): T[] {
    if (this.#size === 0) return [];
    const result: T[] = [];
    const start = this.#size < this.#capacity ? 0 : this.#head;
    for (let i = 0; i < this.#size; i += 1) {
      const index = (start + i) % this.#capacity;
      const item = this.#items[index];
      if (item !== undefined) {
        result.push(item);
      }
    }
    return result;
  }

  clear(): void {
    this.#items.fill(undefined);
    this.#head = 0;
    this.#size = 0;
    this.#totalPushed = 0;
  }
}
