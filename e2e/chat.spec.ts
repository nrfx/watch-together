import { test, expect, type Page } from '@playwright/test';

async function create(page: Page) {
  await page.goto('/');
  await page.getByTestId('profile-name').fill('Алиса');
  await page.getByTestId('create-room-btn').click();
  await expect(page.getByTestId('chat')).toBeVisible();
  return page.url();
}

test('two viewers exchange messages, delivery receipts, typing, system events and reactions', async ({ browser, page }) => {
  const b = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const errors: string[] = [];
  for (const p of [page, b]) p.on('pageerror', e => errors.push(e.message));
  const url = await create(page);
  const text = '<b>Посмотрим вместе?</b> 🍿';
  await page.getByTestId('chat-input').fill(text);
  await page.getByTestId('chat-send').click();
  await expect(page.getByTestId('chat-message')).toContainText('Отправлено');
  await b.goto(url);
  await expect(b.getByTestId('chat-message')).toContainText(text);
  await expect(b.getByTestId('chat-log').locator('b')).toHaveCount(0);
  await expect(page.getByTestId('chat-message')).toContainText('Доставлено');
  await b.getByTestId('chat-input').fill('Да!');
  await expect(page.getByTestId('typing')).toContainText('печатает');
  await b.getByTestId('chat-input').press('Enter');
  await expect(page.getByTestId('typing')).toHaveCount(0);
  await expect(page.getByTestId('chat-log')).toContainText('Да!');
  await expect(b.getByTestId('chat-message').last()).toContainText('Доставлено');
  await page.getByTestId('load-test-video-btn').click();
  await expect(b.getByTestId('chat-system')).toContainText('смена видео');
  await page.getByTestId('join-playback-btn').click();
  await page.getByTestId('toggle-play-btn').click();
  await expect(b.getByTestId('chat-log')).toContainText('воспроизведение');
  await page.getByTestId('seek-forward-btn').click();
  await expect(b.getByTestId('chat-log')).toContainText('перемотка');
  await page.getByTestId('toggle-play-btn').click();
  await expect(b.getByTestId('chat-log')).toContainText('пауза');
  await b.getByRole('button', { name: 'Реакция 🔥' }).click();
  for (const p of [page, b]) {
    await expect(p.getByTestId('reaction-burst')).toHaveText('🔥');
    expect(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
  await b.close();
  await expect(page.getByTestId('participant-partner')).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId('chat-message')).toHaveCount(2);
  await expect(page.getByTestId('chat-message').first()).toContainText('Доставлено');
  expect(errors).toEqual([]);
});

test('local Russian emoji search, Noto stickers and validated custom images', async ({ browser, page }) => {
  const b = await browser.newPage();
  const foreign: string[] = [];
  for (const p of [page, b]) {
    p.on('request', req => {
      if (/^https?:/.test(req.url()) && new URL(req.url()).hostname !== '127.0.0.1') foreign.push(req.url());
    });
  }
  const url = await create(page);
  await b.goto(url);
  await expect(b.getByTestId('chat')).toBeVisible();
  await page.getByRole('button', { name: 'Эмодзи', exact: true }).click();
  const picker = page.locator('emoji-picker');
  await picker.getByLabel('Искать', { exact: true }).fill('сердце');
  await picker.getByRole('option', { name: /сердце/i }).first().click();
  await expect(page.getByTestId('chat-input')).not.toHaveValue('');
  await page.getByTestId('chat-send').click();
  await expect(b.getByTestId('chat-message')).toHaveCount(1);

  const stickers = page.getByRole('button', { name: 'Стикеры', exact: true });
  await stickers.click();
  await expect(page.getByTestId('sticker-option')).toHaveCount(36);
  await page.getByTestId('sticker-option').first().click();
  await expect(b.getByTestId('chat-log').getByAltText('Сердце')).toHaveJSProperty('naturalWidth', 512);
  await stickers.click();
  const file = page.getByTestId('sticker-file');
  await file.setInputFiles({ name: 'bad.png', mimeType: 'image/png', buffer: Buffer.from('<svg></svg>') });
  await expect(page.getByRole('alert')).toContainText('PNG или WebP');
  await file.setInputFiles({ name: 'big.png', mimeType: 'image/png', buffer: Buffer.alloc(524289) });
  await expect(page.getByRole('alert')).toContainText('512 КБ');
  const png = await page.getByTestId('chat-input').screenshot();
  await file.setInputFiles({ name: 'good.png', mimeType: 'image/png', buffer: png });
  const image = b.getByTestId('chat-log').getByAltText('Свой стикер');
  await expect(image).toBeVisible();
  await expect.poll(() => image.evaluate(img => (img as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  await b.reload();
  await expect(image).toBeVisible();
  await b.getByRole('button', { name: 'Стикеры', exact: true }).click();
  await expect(b.getByTestId('sticker-option')).toHaveCount(37);
  expect(foreign).toEqual([]);
  await b.close();
});

test('long conversations scroll inside the chat and reopen at the latest message', async ({ page }) => {
  await create(page);
  for (let i = 0; i < 9; i++) {
    await page.getByTestId('chat-input').fill('Сообщение ' + i);
    await page.getByTestId('chat-send').click();
    await expect(page.getByTestId('chat-message')).toHaveCount(i + 1);
  }
  await page.reload();
  await expect(page.getByTestId('chat-message')).toHaveCount(9);
  await expect(page.getByTestId('chat-input')).toBeInViewport();
  await expect(page.getByTestId('chat-message').last()).toBeInViewport();
  await expect(page.getByTestId('chat-message').first()).not.toBeInViewport();
});
