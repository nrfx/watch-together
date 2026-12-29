import { expect, test } from '@playwright/test';

test('устанавливаемая оболочка открывается офлайн, API и Socket.IO остаются сетевыми', async ({ page, context, request }) => {
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', line => { if (line.type() === 'error') errors.push(line.text()); });
  await page.goto('/');
  const path = await page.locator('link[rel="manifest"]').getAttribute('href');
  expect(path).toBe('/manifest.webmanifest');
  const manifest = await (await request.get(path!)).json();
  expect(manifest).toMatchObject({
    name: 'Смотрим вместе', short_name: 'Вместе', lang: 'ru', display: 'standalone', start_url: '/',
    icons: expect.arrayContaining([
      expect.objectContaining({ sizes: '192x192' }),
      expect.objectContaining({ sizes: '512x512', purpose: 'maskable' }),
      expect.objectContaining({ sizes: '512x512', src: '/icons/512.png' }),
    ]),
  });
  const apple = await page.locator('link[rel="apple-touch-icon"]').getAttribute('href');
  for (const { src, sizes } of [...manifest.icons, { src: apple, sizes: '180x180' }]) {
    const size = await page.evaluate(async src => {
      const icon = new Image();
      icon.src = src;
      await icon.decode();
      return icon.naturalWidth + 'x' + icon.naturalHeight;
    }, src);
    expect(size).toBe(sizes);
  }
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  await page.reload();
  expect(await page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  const online = await page.evaluate(async () => {
    const health = await fetch('/api/health');
    const socket = await fetch('/socket.io/?EIO=4&transport=polling');
    const requests = await Promise.all((await caches.keys()).map(async key => (await caches.open(key)).keys()));
    return {
      success: health.ok && socket.ok,
      cached: requests.flat().map(r => new URL(r.url).pathname),
    };
  });
  expect(online.success).toBe(true);
  expect(online.cached).toContain('/index.html');
  expect(online.cached.filter(path => /api\/|socket\.io|Adapter|hls-|emoji-picker|stickers\//.test(path))).toEqual([]);
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByTestId('create-room-btn')).toBeVisible();
  expect(errors).toEqual([]);
  for (const url of ['/api/health', '/socket.io/?EIO=4&transport=polling']) {
    expect(await page.evaluate(url => fetch(url).then(() => true, () => false), url)).toBe(false);
  }
});

test('установка оболочки не расходует лимит запросов к API комнат', async ({ request }) => {
  const remaining = async () => Number((await request.get('/api/health')).headers()['x-ratelimit-remaining']);
  const before = await remaining();
  for (const path of ['/sw.js', '/icons/192.png', '/movie-night.webp']) {
    const asset = await request.get(path);
    expect(asset.ok()).toBe(true);
    expect(asset.headers()['x-ratelimit-limit']).toBeTruthy();
  }
  expect(await remaining()).toBe(before - 1);
});
