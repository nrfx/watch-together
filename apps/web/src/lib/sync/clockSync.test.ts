import { describe, expect, it } from 'vitest';
import { ClockSync } from './clockSync';

describe('ClockSync', () => {
  it('takes 5 samples and picks the one with minimum RTT', async () => {
    let now = 1_000;
    const serverTrueOffset = 500;
    const rtts = [120, 80, 20, 140, 60];
    let idx = 0;

    const clock = new ClockSync(
      async (clientSentMs) => {
        const rtt = rtts[idx++] ?? 100;
        now += rtt / 2;
        const serverMs = now + serverTrueOffset;
        now += rtt / 2;
        return { clientSentMs, serverMs };
      },
      {
        samples: 5,
        sampleDelayMs: 0,
        nowFn: () => now,
      },
    );

    const res = await clock.syncNow();
    expect(idx).toBe(5);
    expect(res.minRttMs).toBe(20);
    expect(res.offsetMs).toBe(500);
    expect(clock.serverNowMs()).toBe(now + 500);
  });

  it('ignores transient failed ping samples', async () => {
    let now = 2_000;
    let count = 0;
    const clock = new ClockSync(
      async (clientSentMs) => {
        count += 1;
        if (count === 1 || count === 3) {
          throw new Error('network error');
        }
        now += 10;
        return { clientSentMs, serverMs: now + 250 };
      },
      { samples: 5, sampleDelayMs: 0, nowFn: () => now },
    );

    const res = await clock.syncNow();
    expect(res.minRttMs).toBe(10);
    expect(res.offsetMs).toBe(255);
  });
});
