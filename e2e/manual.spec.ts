import { expect, test } from '@playwright/test';

test('ручной режим — общий отсчёт, сигналы, таймер и выход из режима', async ({ browser, page }) => {
  const phone = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const external = 'https://example.org/watch';
  const errors: string[] = [];
  for (const viewer of [page, phone]) {
    viewer.on('pageerror', err => errors.push(err.message));
    await viewer.route(external, route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<p>Внешний плеер</p>' }));
  }
  await page.goto('/');
  await page.getByTestId('create-room-btn').click();
  await expect(page.getByTestId('participant-self')).toBeVisible();
  await phone.goto(page.url());
  await expect(page.getByTestId('participant-partner')).toBeVisible();
  await page.getByTestId('source-url-input').fill(external);
  await page.getByTestId('load-source-btn').click();
  for (const viewer of [page, phone]) {
    const frame = viewer.getByTestId('manual-frame');
    await expect(frame).toHaveAttribute('sandbox', 'allow-scripts allow-same-origin allow-presentation');
    await expect(frame.contentFrame().getByText('Внешний плеер')).toBeVisible();
    await expect(viewer.getByTestId('external-notice')).toContainText('без автосинхронизации');
    await expect(viewer.getByRole('link', { name: 'Открыть в новой вкладке' })).toHaveAttribute('href', external);
    await expect(viewer.getByTestId('toggle-play-btn')).toHaveCount(0);
    await expect(viewer.getByTestId('manual-start')).toBeInViewport();
    expect(await viewer.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
  await page.getByTestId('manual-start').click();
  for (const value of ['3', '2', '1', 'Старт!']) {
    await Promise.all([page,phone].map(viewer => expect(viewer.getByTestId('manual-signal')).toHaveText(value, { timeout: 2200 })));
  }
  await expect(phone.getByTestId('manual-time')).toHaveText('00:01');
  await phone.getByTestId('manual-pause').click();
  await expect(page.getByTestId('manual-signal')).toHaveText('Пауза');
  const frozen = await page.getByTestId('manual-time').innerText();
  await phone.reload();
  await expect(phone.getByTestId('manual-resume')).toBeEnabled();
  await expect(phone.getByTestId('manual-time')).toHaveText(frozen);
  await phone.getByTestId('manual-resume').click();
  await expect(page.getByTestId('manual-signal')).toHaveText('Продолжаем');
  await expect(page.getByTestId('manual-time')).not.toHaveText(frozen);
  await page.getByTestId('load-test-video-btn').click();
  await expect(phone.getByTestId('manual-frame')).toHaveCount(0);
  await expect(phone.getByTestId('join-playback-btn')).toBeVisible();
  await expect(page.getByTestId('chat-log')).toContainText('Продолжаем');
  await page.getByTestId('join-playback-btn').click();
  const http = 'http://example.org/watch';
  await page.getByRole('button', { name: 'Сменить видео' }).click();
  await page.getByTestId('source-url-input').fill(http);
  await page.getByTestId('load-source-btn').click();
  for (const viewer of [page, phone]) {
    const link = viewer.getByRole('link', { name: 'Открыть в новой вкладке' });
    await expect(link).toHaveAttribute('href', http);
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    await expect(viewer.getByTestId('manual-frame')).toHaveCount(0);
    await expect(viewer.getByTestId('manual-time')).toHaveText('00:00');
    await expect(viewer.getByTestId('manual-start')).toBeEnabled();
  }
  expect(errors).toEqual([]);
  await phone.close();
});
