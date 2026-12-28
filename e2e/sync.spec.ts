import { expect, test, type Page } from '@playwright/test';

async function getVideoState(page: Page) {
  return page.evaluate(() => {
    const v = document.querySelector('video');
    if (!v) return null;
    return {
      paused: v.paused,
      currentTime: v.currentTime,
      duration: v.duration,
      readyState: v.readyState,
    };
  });
}

async function readSeq(page: Page): Promise<number> {
  const text = await page.getByTestId('sync-debug').textContent();
  const m = /seq:\s*(\d+)/.exec(text ?? '');
  return m ? Number(m[1]) : -1;
}

test('two independent browser contexts sync play, pause, seek, reconnect, and hold on local mp4', async ({
  browser,
}) => {
  const contextA = await browser.newContext();
  const contextB = await browser.newContext();
  const pageA = await contextA.newPage();
  const pageB = await contextB.newPage();

  const errors: string[] = [];
  pageA.on('pageerror', (err) => errors.push(`A: ${err.message}`));
  pageB.on('pageerror', (err) => errors.push(`B: ${err.message}`));

  // Context A creates a room
  await pageA.goto('/');
  await pageA.getByTestId('profile-name').fill('Алиса');
  await pageA.getByTestId('create-room-btn').click();
  await pageA.waitForURL(/\/r\/[A-Za-z0-9_-]{16,}/);
  const roomUrl = pageA.url();

  // Context B joins the same room
  await pageB.goto('/');
  await pageB.getByTestId('profile-name').fill('Боб');
  await pageB.getByTestId('profile-name').blur();
  await pageB.goto(roomUrl);
  await expect(pageB.getByTestId('participant-partner')).toBeVisible();
  await expect(pageA.getByTestId('participant-partner')).toBeVisible();

  // Context A loads local test mp4
  await pageA.getByTestId('load-test-video-btn').click();
  await expect(pageA.getByTestId('join-playback-btn')).toBeVisible();
  await expect(pageB.getByTestId('join-playback-btn')).toBeVisible();

  await expect
    .poll(async () => (await getVideoState(pageA))?.readyState ?? 0)
    .toBeGreaterThanOrEqual(1);
  await expect
    .poll(async () => (await getVideoState(pageB))?.readyState ?? 0)
    .toBeGreaterThanOrEqual(1);

  // Both join playback (user gesture unlocks autoplay)
  await pageA.getByTestId('join-playback-btn').click();
  await pageB.getByTestId('join-playback-btn').click();

  // Play from A -> B starts playing within 500ms
  const playStart = Date.now();
  await pageA.getByTestId('toggle-play-btn').click();
  await pageB.waitForFunction(() => {
    const v = document.querySelector('video');
    return Boolean(v && !v.paused);
  });
  const playLatencyMs = Date.now() - playStart;
  expect(playLatencyMs).toBeLessThan(500);

  await pageA.waitForTimeout(2_000);
  const stateA1 = await getVideoState(pageA);
  const stateB1 = await getVideoState(pageB);
  expect(stateA1?.paused).toBe(false);
  expect(stateB1?.paused).toBe(false);
  const playingDrift = Math.abs((stateA1?.currentTime ?? 0) - (stateB1?.currentTime ?? 0));
  expect(playingDrift).toBeLessThan(0.5);

  // Pause from B -> A pauses within 500ms
  const pauseStart = Date.now();
  await pageB.getByTestId('toggle-play-btn').click();
  await pageA.waitForFunction(() => {
    const v = document.querySelector('video');
    return Boolean(v && v.paused);
  });
  const pauseLatencyMs = Date.now() - pauseStart;
  expect(pauseLatencyMs).toBeLessThan(500);

  // Echo-loop check: seq stays completely stable for 1.5s
  const seqAfterPause = await readSeq(pageA);
  await pageA.waitForTimeout(1_500);
  expect(await readSeq(pageA)).toBe(seqAfterPause);
  expect(await readSeq(pageB)).toBe(seqAfterPause);
  expect((await getVideoState(pageA))?.paused).toBe(true);
  expect((await getVideoState(pageB))?.paused).toBe(true);

  // Seek from A to 12s -> B converges to 12 ± 0.5s
  await pageA.evaluate(() => {
    const v = document.querySelector('video');
    if (v) v.currentTime = 12;
  });
  await expect
    .poll(async () => Math.abs(((await getVideoState(pageB))?.currentTime ?? 0) - 12))
    .toBeLessThan(0.5);
  expect((await getVideoState(pageB))?.paused).toBe(true);

  // Resume from A, reload B (reconnect), verify B catches up
  await pageA.getByTestId('toggle-play-btn').click();
  await pageA.waitForFunction(() => {
    const v = document.querySelector('video');
    return Boolean(v && !v.paused);
  });
  await pageB.reload();
  await expect(pageB.getByTestId('join-playback-btn')).toBeVisible();
  await pageB.getByTestId('join-playback-btn').click();
  await pageB.waitForFunction(() => {
    const v = document.querySelector('video');
    return Boolean(v && !v.paused);
  });
  await pageB.waitForTimeout(500);
  const stateA2 = await getVideoState(pageA);
  const stateB2 = await getVideoState(pageB);
  const reconnectDrift = Math.abs((stateA2?.currentTime ?? 0) - (stateB2?.currentTime ?? 0));
  expect(reconnectDrift).toBeLessThan(0.5);

  // Hold ("Подожди меня") pauses A and shows waiting banner; "Продолжить без ожидания" resumes
  await pageB.getByTestId('hold-btn').click();
  await expect(pageA.getByTestId('waiting-banner')).toBeVisible();
  await pageA.waitForFunction(() => {
    const v = document.querySelector('video');
    return Boolean(v && v.paused);
  });
  await pageA.getByTestId('continue-without-waiting-btn').click();
  await expect(pageA.getByTestId('waiting-banner')).toBeHidden();
  await pageA.waitForFunction(() => {
    const v = document.querySelector('video');
    return Boolean(v && !v.paused);
  });
  await pageB.waitForFunction(() => {
    const v = document.querySelector('video');
    return Boolean(v && !v.paused);
  });

  console.log(
    `[E2E metrics] playLatency=${playLatencyMs}ms pauseLatency=${pauseLatencyMs}ms playingDrift=${playingDrift.toFixed(3)}s reconnectDrift=${reconnectDrift.toFixed(3)}s`,
  );

  expect(errors).toEqual([]);
  await contextA.close();
  await contextB.close();
});

test('enforces optional room password and maxParticipants limit (2)', async ({
  browser,
}) => {
  const ctxA = await browser.newContext();
  const ctxB = await browser.newContext();
  const ctxC = await browser.newContext();
  const pageA = await ctxA.newPage();
  const pageB = await ctxB.newPage();
  const pageC = await ctxC.newPage();

  await pageA.goto('/');
  await pageA.getByTestId('create-password').fill('кино2026');
  await pageA.getByTestId('create-room-btn').click();
  await pageA.waitForURL(/\/r\/[A-Za-z0-9_-]{16,}/);
  const roomUrl = pageA.url();

  // B enters wrong password first, then right password
  await pageB.goto(roomUrl);
  await expect(pageB.getByTestId('room-password-input')).toBeVisible();
  await pageB.getByTestId('room-password-input').fill('wrong');
  await pageB.getByTestId('room-password-submit').click();
  await expect(pageB.getByTestId('password-error')).toContainText('Неверный пароль');

  await pageB.getByTestId('room-password-input').fill('кино2026');
  await pageB.getByTestId('room-password-submit').click();
  await expect(pageB.getByTestId('participant-partner')).toBeVisible();

  // 3rd user C gets room-full error
  await pageC.goto(roomUrl);
  await pageC.getByTestId('room-password-input').fill('кино2026');
  await pageC.getByTestId('room-password-submit').click();
  await expect(pageC.getByTestId('room-error')).toContainText('максимум участников');

  await ctxA.close();
  await ctxB.close();
  await ctxC.close();
});
