import { describe, expect, it } from 'vitest';
import { RingBuffer } from './ringBuffer';

describe('RingBuffer', () => {
  it('rejects invalid capacities', () => {
    expect(() => new RingBuffer(0)).toThrow(RangeError);
    expect(() => new RingBuffer(-3)).toThrow(RangeError);
    expect(() => new RingBuffer(1.5)).toThrow(RangeError);
    expect(() => new RingBuffer(Number.NaN)).toThrow(RangeError);
  });

  it('keeps chronological FIFO order before and after wraparound', () => {
    const buf = new RingBuffer<number>(3);
    expect(buf.size).toBe(0);
    expect(buf.latest()).toBeNull();
    expect(buf.toArray()).toEqual([]);

    buf.push(1);
    buf.push(2);
    expect(buf.size).toBe(2);
    expect(buf.totalPushed).toBe(2);
    expect(buf.droppedCount).toBe(0);
    expect(buf.latest()).toBe(2);
    expect(buf.toArray()).toEqual([1, 2]);

    buf.push(3);
    buf.push(4);
    buf.push(5);
    expect(buf.size).toBe(3);
    expect(buf.totalPushed).toBe(5);
    expect(buf.droppedCount).toBe(2);
    expect(buf.latest()).toBe(5);
    expect(buf.toArray()).toEqual([3, 4, 5]);
  });

  it('resets state cleanly on clear()', () => {
    const buf = new RingBuffer<string>(2);
    buf.push('a');
    buf.push('b');
    buf.push('c');
    expect(buf.droppedCount).toBe(1);

    buf.clear();
    expect(buf.size).toBe(0);
    expect(buf.totalPushed).toBe(0);
    expect(buf.droppedCount).toBe(0);
    expect(buf.latest()).toBeNull();
    expect(buf.toArray()).toEqual([]);

    buf.push('x');
    expect(buf.toArray()).toEqual(['x']);
  });
});
