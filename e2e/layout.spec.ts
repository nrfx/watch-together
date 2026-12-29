import { expect, test, type Page } from '@playwright/test';

const desktop = { width: 1280, height: 800 };
const portrait = { width: 390, height: 844 };
const landscape = { width: 844, height: 390 };

async function checkLayout(page: Page) {
  await page.evaluate(() => document.fonts.ready);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
  const undersized = await page.locator('button:visible, a:visible, input:visible, textarea:visible').evaluateAll(nodes =>
    nodes.filter(node => {
      const { width, height } = node.getBoundingClientRect();
      return width < 44 || height < 44;
    }).map(node => node.getAttribute('aria-label') ?? node.id ?? node.textContent));
  expect(undersized).toEqual([]);
}

async function watch(page: Page) {
  await page.goto('/');
  await page.getByTestId('create-room-btn').click();
  await page.getByTestId('load-test-video-btn').click();
  await page.getByTestId('join-playback-btn').click();
  await expect(page.getByTestId('toggle-play-btn')).toBeEnabled();
  await expect(page.getByTestId('chat')).toBeVisible();
}

test('главная и вход по приглашению помещаются на первом экране', async ({ page }) => {
  await page.goto('/');
  for (const size of [desktop, portrait]) {
    await page.setViewportSize(size);
    await checkLayout(page);
    await expect(page.getByTestId('create-room-btn')).toBeInViewport({ ratio: 1 });
  }
  await page.getByRole('button', { name: 'Сменить аватар' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await checkLayout(page);
  await page.keyboard.press('Escape');
  await page.getByTestId('join-mode').click();
  await expect(page.getByTestId('join-room-btn')).toBeInViewport({ ratio: 1 });
  await page.getByTestId('join-input').fill('/r/xxxxxxxxxxxxxxxx');
  await page.getByTestId('join-room-btn').click();
  await expect(page.getByTestId('room-error')).toBeVisible();
  await checkLayout(page);
});

test('чат справа сворачивается, общий полный экран сохраняет видео и черновик', async ({ page }) => {
  await page.setViewportSize(desktop);
  await watch(page);
  const theater = page.getByTestId('theater');
  const video = page.getByTestId('video-element');
  const original = await video.elementHandle();
  const chat = page.getByTestId('chat');
  const input = page.getByTestId('chat-input');
  const box = (await video.boundingBox())!;
  const sidebar = (await chat.boundingBox())!;
  expect(sidebar.x).toBeGreaterThan(box.x + box.width);
  expect(sidebar.width).toBeCloseTo(344, 0);
  await checkLayout(page);
  await input.fill('Смотрим?');
  await page.getByTestId('close-chat-btn').click();
  await expect(chat).toBeHidden();
  expect((await video.boundingBox())!.width).toBeGreaterThan(box.width);
  await page.getByTestId('toggle-chat-btn').click();
  await page.getByTestId('fullscreen-btn').click();
  await expect.poll(() => theater.evaluate(el => document.fullscreenElement === el)).toBe(true);
  await expect(chat).toBeInViewport({ ratio: 1 });
  await page.getByTestId('fullscreen-btn').click();
  await expect(theater).toHaveAttribute('data-full', 'false');
  await expect.poll(() => page.evaluate(() => !document.fullscreenElement)).toBe(true);
  await page.evaluate(() => { Object.defineProperty(document, 'fullscreenEnabled', { value: false }); });
  await page.getByTestId('fullscreen-btn').click();
  await expect(theater).toHaveAttribute('data-full', 'true');
  await expect(theater).toHaveCSS('position', 'fixed');
  await page.keyboard.press('Escape');
  await expect(theater).toHaveAttribute('data-full', 'false');
  await expect(input).toHaveValue('Смотрим?');
  expect(await original!.evaluate(el => el.isConnected)).toBe(true);
});

test('портретный режим сохраняет позицию плеера и поле ввода над клавиатурой', async ({ page }) => {
  await page.setViewportSize(portrait);
  await watch(page);
  const video = page.getByTestId('video-element');
  const input = page.getByTestId('chat-input');
  const before = (await video.boundingBox())!;
  expect((await page.getByTestId('chat').boundingBox())!.y).toBeGreaterThan(before.y + before.height);
  await input.fill('Черновик');
  for (const height of [460, 380]) {
    await page.evaluate(height => {
      const view = window.visualViewport!;
      Object.defineProperties(view, {
        height: { configurable: true, value: height },
        offsetTop: { configurable: true, value: 18 },
      });
      view.dispatchEvent(new Event('resize'));
      view.dispatchEvent(new Event('scroll'));
    }, height);
    await expect(page.locator('html')).toHaveCSS('--vvh', height + 'px');
    const after = (await video.boundingBox())!;
    expect(after.y - 18).toBeCloseTo(before.y);
    const field = (await input.boundingBox())!;
    expect(field.y + field.height).toBeLessThanOrEqual(height + 18);
    expect(field.y).toBeGreaterThanOrEqual(after.y + after.height);
    await expect(input).toBeFocused();
  }
});

test('поворот телефона включает видео с выдвижным чатом без перезагрузки', async ({ page }) => {
  await page.setViewportSize(portrait);
  await watch(page);
  await checkLayout(page);
  const theater = page.getByTestId('theater');
  const video = await page.getByTestId('video-element').elementHandle();
  const chat = page.getByTestId('chat');
  const input = page.getByTestId('chat-input');
  await input.fill('Привет!');
  await page.setViewportSize(landscape);
  await expect(theater).toHaveAttribute('data-overlay', 'true');
  await expect(chat).toBeHidden();
  await expect.poll(() => theater.boundingBox()).toEqual({ x: 0, y: 0, ...landscape });
  await page.getByTestId('toggle-chat-btn').click();
  await expect(chat).toBeInViewport({ ratio: 1 });
  await expect(page.getByTestId('fullscreen-btn')).toBeHidden();
  await expect(input).toHaveValue('Привет!');
  await checkLayout(page);
  await page.getByTestId('close-chat-btn').click();
  await page.getByTestId('fullscreen-btn').click();
  await expect(theater).toHaveAttribute('data-full', 'false');
  await page.setViewportSize(portrait);
  await expect(chat).toBeInViewport({ ratio: 1 });
  await expect(input).toHaveValue('Привет!');
  expect(await video!.evaluate(el => el.isConnected)).toBe(true);
});

test('при просмотре панель скрывается и возвращается при движении мыши', async ({ page }) => {
  await page.setViewportSize(desktop);
  await watch(page);
  await page.getByTestId('toggle-play-btn').click();
  await page.mouse.move(400, 300);
  const controls = page.getByRole('group', { name: 'Управление просмотром' });
  await expect(controls).toHaveCSS('opacity', '0', { timeout: 6000 });
  await page.mouse.move(405, 305);
  await expect(controls).toHaveCSS('opacity', '1');
});
