import { afterEach, describe, expect, it, vi } from 'vitest';
import { BufferingMonitor } from './bufferingMonitor';

describe('BufferingMonitor', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('does not report short buffering under 1.5s', () => {
    vi.useFakeTimers();
    const events: boolean[] = [];
    const monitor = new BufferingMonitor((b) => events.push(b), 1_500);

    monitor.update(true);
    vi.advanceTimersByTime(1_000);
    monitor.update(false);
    vi.advanceTimersByTime(2_000);

    expect(events).toEqual([]);
  });

  it('reports true after 1.5s stall and false immediately on recovery', () => {
    vi.useFakeTimers();
    const events: boolean[] = [];
    const monitor = new BufferingMonitor((b) => events.push(b), 1_500);

    monitor.update(true);
    vi.advanceTimersByTime(1_499);
    expect(events).toEqual([]);

    vi.advanceTimersByTime(1);
    expect(events).toEqual([true]);

    monitor.update(false);
    expect(events).toEqual([true, false]);
  });
});
