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

test('keeps diagnostics off by default and collects full JSON report when ?debug=1 is enabled', async ({
  browser,
}) => {
  const ctxNormal = await browser.newContext();
  const pageNormal = await ctxNormal.newPage();
  const errors: string[] = [];
  pageNormal.on('pageerror', (err) => errors.push(`normal: ${err.message}`));

  await pageNormal.goto('/');
  await pageNormal.getByTestId('create-room-btn').click();
  await pageNormal.waitForURL(/\/r\/[A-Za-z0-9_-]{16,}/);
  const roomUrl = pageNormal.url();

  await expect(pageNormal.getByTestId('sync-diagnostics-panel')).toHaveCount(0);
  const hasGlobalInNormal = await pageNormal.evaluate(
    () => typeof (window as unknown as Record<string, unknown>).__watchTogetherDiagnostics !== 'undefined',
  );
  expect(hasGlobalInNormal).toBe(false);
  await ctxNormal.close();

  const ctxDebug = await browser.newContext();
  const pageDebug = await ctxDebug.newPage();
  pageDebug.on('pageerror', (err) => errors.push(`debug: ${err.message}`));

  await pageDebug.goto(`${roomUrl}?debug=1`);
  await expect(pageDebug.getByTestId('sync-diagnostics-panel')).toBeVisible();

  await pageDebug.getByTestId('load-test-video-btn').click();
  await expect(pageDebug.getByTestId('join-playback-btn')).toBeVisible();
  await expect
    .poll(async () => (await getVideoState(pageDebug))?.readyState ?? 0)
    .toBeGreaterThanOrEqual(1);
  const loadedDuration = (await getVideoState(pageDebug))?.duration ?? 0;
  expect(loadedDuration).toBeGreaterThanOrEqual(180);

  await pageDebug.getByTestId('join-playback-btn').click();
  await pageDebug.getByTestId('toggle-play-btn').click();
  await pageDebug.waitForFunction(() => {
    const v = document.querySelector('video');
    return Boolean(v && !v.paused);
  });

  // Play long enough for the 1.5s lead measurement and 3-5s sliding-window effectiveRateEstimate to populate.
  await pageDebug.waitForTimeout(4_300);

  await expect(pageDebug.getByTestId('diag-lead-tile')).toBeVisible();

  const report = await pageDebug.evaluate(() => {
    const diag = (
      window as unknown as {
        __watchTogetherDiagnostics?: { exportReport: () => Record<string, unknown> };
      }
    ).__watchTogetherDiagnostics;
    return diag ? diag.exportReport() : null;
  });

  expect(report).not.toBeNull();
  const typedReport = report as {
    schemaVersion: number;
    milestones: Record<string, { details?: Record<string, unknown> } | null>;
    samples: Array<Record<string, unknown>>;
    events: Array<{ type: string }>;
  };

  expect(typedReport.schemaVersion).toBe(1);
  for (const milestone of [
    'sessionStarted',
    'firstSocketConnect',
    'firstRoomJoinAck',
    'firstClockSyncCompleted',
    'firstRoomStateReceived',
    'firstRoomStateWithSource',
    'controllerCreated',
    'joinedPlaybackClicked',
    'firstPlayCommandApplied',
    'firstPlayingEvent',
    'firstVideoAdvance',
  ]) {
    expect(typedReport.milestones[milestone], `milestone ${milestone}`).not.toBeNull();
  }

  expect(typedReport.milestones.controllerCreated?.details?.clockSyncCompletedYet).toBe(true);

  const samplesWithEffectiveRate = typedReport.samples.filter(
    (s) => typeof s.effectiveRateEstimate === 'number',
  );
  expect(samplesWithEffectiveRate.length).toBeGreaterThan(0);
  const lastEffective = samplesWithEffectiveRate[samplesWithEffectiveRate.length - 1];
  expect(lastEffective?.effectiveRateEstimate as number).toBeGreaterThan(0.85);
  expect(lastEffective?.effectiveRateEstimate as number).toBeLessThan(1.15);

  const samplesWithLead = typedReport.samples.filter(
    (s) => typeof s.leadSec === 'number' && Number(s.leadSamplesCount) >= 1,
  );
  expect(samplesWithLead.length).toBeGreaterThan(0);

  for (const field of [
    'targetSec',
    'actualSec',
    'driftSec',
    'leadSec',
    'leadSamplesCount',
    'dateNowMs',
    'perfNowMs',
    'serverNowMs',
    'offsetMs',
    'minRttMs',
    'currentRttMs',
    'requestedRate',
    'videoPlaybackRate',
    'videoDefaultPlaybackRate',
    'effectiveRateEstimate',
    'readyState',
    'networkState',
    'paused',
    'seeking',
    'buffering',
    'visibilityState',
  ]) {
    expect(field in (lastEffective ?? {}), `sample field ${field}`).toBe(true);
  }

  const eventTypes = new Set(typedReport.events.map((e) => e.type));
  for (const expectedEvent of [
    'media:play',
    'media:playing',
    'clock:ping',
    'room:state_received',
    'adapter:command',
    'video:actual_start',
    'sync:lead_updated',
  ]) {
    expect(eventTypes.has(expectedEvent), `event ${expectedEvent}`).toBe(true);
  }

  const rateChanges = typedReport.events.filter((e) => e.type === 'media:ratechange');
  expect(rateChanges).toHaveLength(0);

  // Verify collapsible details, raw JSON toggle, and copy button produce valid JSON.
  await pageDebug.getByTestId('diag-toggle-details-btn').click();
  await pageDebug.getByTestId('diag-toggle-raw-json-btn').click();
  const rawJson = await pageDebug.getByTestId('diag-raw-json').inputValue();
  const parsedRaw = JSON.parse(rawJson) as { schemaVersion: number };
  expect(parsedRaw.schemaVersion).toBe(1);

  await pageDebug.getByTestId('diag-copy-json-btn').click();
  await expect(pageDebug.getByTestId('diag-copy-status')).toBeVisible();

  expect(errors).toEqual([]);
  await ctxDebug.close();
});

test('shows non-overlapping embed autoplay hint and reads ?debug=1 metrics from embed adapter', async ({
  browser,
}) => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(err.message));

  await page.route('https://www.youtube.com/iframe_api', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/javascript',
      body: `
        (function () {
          window.YT = {
            PlayerState: { UNSTARTED: -1, ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5 },
            Player: function (el, opts) {
              var state = -1;
              var currentTime = 0;
              var duration = 300;
              var timer = null;
              var iframe = document.createElement('div');
              iframe.setAttribute('data-testid', 'fake-yt-iframe');
              iframe.style.width = '100%';
              iframe.style.height = '100%';
              el.appendChild(iframe);
              var api = {
                playVideo: function () {
                  if (opts.events && opts.events.onAutoplayBlocked) {
                    setTimeout(function () { opts.events.onAutoplayBlocked({ target: api }); }, 10);
                  }
                },
                pauseVideo: function () {
                  state = 2;
                  if (timer) { clearInterval(timer); timer = null; }
                  if (opts.events && opts.events.onStateChange) {
                    opts.events.onStateChange({ data: 2, target: api });
                  }
                },
                seekTo: function (sec) { currentTime = sec; },
                getCurrentTime: function () { return currentTime; },
                getDuration: function () { return duration; },
                getPlayerState: function () { return state; },
                getIframe: function () { return iframe; },
                destroy: function () {
                  if (timer) { clearInterval(timer); timer = null; }
                  if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
                }
              };
              window.__ytStub = {
                userPlay: function (startSec) {
                  if (typeof startSec === 'number') currentTime = startSec;
                  state = 1;
                  if (opts.events && opts.events.onStateChange) {
                    opts.events.onStateChange({ data: 1, target: api });
                  }
                  if (timer) clearInterval(timer);
                  var last = performance.now();
                  timer = setInterval(function () {
                    var now = performance.now();
                    currentTime += (now - last) / 1000;
                    last = now;
                  }, 100);
                }
              };
              setTimeout(function () {
                if (opts.events && opts.events.onReady) opts.events.onReady({ target: api });
              }, 20);
              return api;
            }
          };
          if (typeof window.onYouTubeIframeAPIReady === 'function') {
            window.onYouTubeIframeAPIReady();
          }
        })();
      `,
    });
  });

  await page.goto('/');
  await page.getByTestId('create-room-btn').click();
  await page.waitForURL(/\/r\/[A-Za-z0-9_-]{16,}/);
  const roomUrl = page.url();

  await page.goto(`${roomUrl}?debug=1`);
  await expect(page.getByTestId('sync-diagnostics-panel')).toBeVisible();

  await page.getByTestId('source-url-input').fill('https://www.youtube.com/watch?v=M7lc1UVf-VE');
  await page.getByTestId('load-source-btn').click();
  await expect(page.getByTestId('join-playback-btn')).toBeVisible();
  await page.getByTestId('join-playback-btn').click();
  await page.waitForFunction(() => Boolean((window as { __ytStub?: unknown }).__ytStub));

  // Advance room position to 10s, then trigger play -> stub fires onAutoplayBlocked -> side hint appears without covering iframe.
  await page.getByTestId('seek-forward-btn').click();
  await page.waitForTimeout(150);
  await page.getByTestId('toggle-play-btn').click();
  const hint = page.getByTestId('embed-autoplay-hint');
  await expect(hint).toBeVisible();

  const assertNoOverlapAndCenterHit = async () => {
    const embedBox = await page.getByTestId('embed-container').boundingBox();
    const hintBox = await hint.boundingBox();
    expect(embedBox).not.toBeNull();
    expect(hintBox).not.toBeNull();
    const e = embedBox!;
    const h = hintBox!;
    const overlaps =
      e.x < h.x + h.width - 1 &&
      e.x + e.width > h.x + 1 &&
      e.y < h.y + h.height - 1 &&
      e.y + e.height > h.y + 1;
    expect(overlaps).toBe(false);

    const centerInsideEmbed = await page.evaluate(() => {
      const container = document.querySelector('[data-testid="embed-container"]');
      if (!container) return false;
      const rect = container.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      return Boolean(hit && container.contains(hit));
    });
    expect(centerInsideEmbed).toBe(true);
  };

  // Desktop side layout check
  await assertNoOverlapAndCenterHit();

  // Mobile portrait layout check (stacked cleanly below)
  await page.setViewportSize({ width: 390, height: 844 });
  await assertNoOverlapAndCenterHit();
  await page.setViewportSize({ width: 1280, height: 720 });

  // Simulate user clicking Play directly inside the embed iframe starting unsynced at 0s.
  // SyncController must resync immediately to the room target (~10s) and hide the hint.
  await page.evaluate(() => {
    (window as { __ytStub?: { userPlay: (s: number) => void } }).__ytStub?.userPlay(0);
  });
  await expect(hint).toBeHidden();

  // Wait long enough for effectiveRateEstimate window (3-5s) to populate from adapter.getTime().
  await page.waitForTimeout(4_200);

  const report = await page.evaluate(() => {
    const diag = (
      window as unknown as {
        __watchTogetherDiagnostics?: { exportReport: () => Record<string, unknown> };
      }
    ).__watchTogetherDiagnostics;
    return diag ? diag.exportReport() : null;
  });

  expect(report).not.toBeNull();
  const typed = report as {
    milestones: Record<string, unknown>;
    samples: Array<Record<string, unknown>>;
  };

  expect(typed.milestones.firstPlayingEvent).not.toBeNull();
  expect(typed.milestones.firstVideoAdvance).not.toBeNull();

  const last = typed.samples.at(-1) ?? {};
  expect(last.actualSec as number).toBeGreaterThanOrEqual(10);
  expect(last.paused).toBe(false);
  expect(last.readyState).toBe(4);
  expect(last.effectiveRateEstimate as number).toBeGreaterThan(0.7);
  expect(last.effectiveRateEstimate as number).toBeLessThan(1.3);

  expect(errors).toEqual([]);
  await ctx.close();
});
