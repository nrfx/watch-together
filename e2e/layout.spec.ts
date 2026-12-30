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
  for (const size of [desktop, landscape, { width: 320, height: 568 }, portrait]) {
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
  await expect(page.getByTestId('fullscreen-btn')).toBeInViewport();
  const picture = (await video!.boundingBox())!;
  expect((await chat.boundingBox())!.x).toBeGreaterThanOrEqual(picture.x + picture.width);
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

for (const [provider, url] of Object.entries({
  YouTube: 'https://www.youtube.com/watch?v=M7lc1UVf-VE',
  VK: 'https://vkvideo.ru/video-123456_789012',
  Rutube: 'https://rutube.ru/video/c6cc4d620b1d4338901770a44b3e82f4/',
})) {
  test(provider + ' — приглашение и управление не закрывают плеер', async ({ page }) => {
    // The provider may be unavailable. Its allocated area must still be clear.
    await page.route('https://**', route => route.abort());
    await page.goto('/');
    await page.getByTestId('create-room-btn').click();
    await expect(page.getByTestId('participant-self')).toBeVisible();
    await page.getByTestId('source-url-input').fill(url);
    await page.getByTestId('load-source-btn').click();
    const join = page.getByTestId('join-playback-btn');
    const embed = page.getByTestId('embed-container');
    const controls = page.getByRole('group', { name: 'Управление просмотром' });
    await expect(join).toBeVisible();
    await expect(embed).toBeVisible();
    for (const viewport of [desktop, { width: 375, height: 667 }]) {
      await page.setViewportSize(viewport);
      const frame = (await embed.boundingBox())!;
      expect(frame.width).toBeGreaterThanOrEqual(viewport.width * 0.6);
      expect((await join.boundingBox())!.y).toBeGreaterThanOrEqual(frame.y + frame.height - 0.5);
      expect((await controls.boundingBox())!.y).toBeGreaterThanOrEqual(frame.y + frame.height - 0.5);
    }
    await join.click();
    await page.getByRole('button', { name: 'Стикеры', exact: true }).click();
    const tray = page.getByRole('button', { name: 'Закрыть', exact: true });
    await expect(tray).toBeVisible();
    const chat = (await page.getByTestId('chat').boundingBox())!;
    expect((await tray.boundingBox())!.y).toBeGreaterThanOrEqual(chat.y);
    const frame = (await embed.boundingBox())!;
    expect((await controls.boundingBox())!.y).toBeGreaterThanOrEqual(frame.y + frame.height - 0.5);
  });
}

test('YouTube центрирует кадр 16:9 при повороте, масштабировании и прокрутке Safari', async ({ page }) => {
  // Exercise the real iframe layout without depending on the external player or a video stream.
  await page.addInitScript(() => {
    Object.defineProperty(document, 'fullscreenEnabled', { value: false });
    type Options = {
      width: string;
      height: string;
      events: { onReady: (event: { target: Player }) => void };
    };
    class Player {
      frame = document.createElement('iframe');
      constructor(slot: HTMLElement, options: Options) {
        this.frame.width = options.width;
        this.frame.height = options.height;
        // Model the reported 59px shift inside a wide iframe. The outer player
        // controls on the iPhone screenshot were centered even with this offset.
        this.frame.srcdoc = `<style>
          body { margin: 0; display: grid; place-items: center; height: 100vh; }
          #image { width: min(100vw, 177.77778vh); aspect-ratio: 16/9; background: teal; }
          @media (min-aspect-ratio: 2/1) { #image { transform: translateX(59px); } }
        </style><div id="image"></div>`;
        slot.replaceWith(this.frame);
        queueMicrotask(() => options.events.onReady({ target: this }));
      }
      getIframe() { return this.frame; }
      getDuration() { return 600; }
      getCurrentTime() { return 0; }
      getPlayerState() { return 2; }
      pauseVideo() {}
      playVideo() {}
      seekTo() {}
      destroy() { this.frame.remove(); }
    }
    Object.assign(window, { YT: { Player } });
  });
  await page.setViewportSize(portrait);
  await page.goto('/?debug=1');
  await page.getByTestId('create-room-btn').click();
  await expect(page.getByTestId('participant-self')).toBeVisible();
  await page.getByTestId('source-url-input').fill('https://www.youtube.com/watch?v=M7lc1UVf-VE');
  await page.getByTestId('load-source-btn').click();
  await page.getByTestId('join-playback-btn').click();
  const iframe = page.getByTestId('embed-container').locator('iframe');
  const controls = page.getByRole('group', { name: 'Управление просмотром' });
  await expect(iframe).toBeVisible();
  const initial = (await iframe.boundingBox())!;
  expect((await controls.boundingBox())!.y).toBeGreaterThanOrEqual(initial.y + initial.height);
  const original = await iframe.elementHandle();
  const image = iframe.contentFrame().locator('#image');
  const theater = page.getByTestId('theater');
  const fullscreen = page.getByTestId('fullscreen-btn');
  await page.addStyleTag({ content: ':root { --safe-left: 59px; --safe-right: 59px; --safe-bottom: 21px; }' });
  await page.setViewportSize({ width: 852, height: 310 });

  async function checkFrame(height: number, width = 852, left = 0) {
    await expect(theater).toHaveAttribute('data-overlay', 'true');
    await expect(theater).toHaveCSS('height', height + 'px');
    const toolbar = (await controls.boundingBox())!;
    expect(toolbar.height).toBe(44);
    const availableHeight = height - 21 - toolbar.height;
    const chat = await page.getByTestId('chat').boundingBox();
    const availableWidth = chat ? chat.x - 59 - left : width;
    const center = left + (chat ? 59 : 0) + availableWidth / 2;
    const expectedWidth = Math.min(availableWidth, availableHeight * 16 / 9);
    const expectedHeight = expectedWidth * 9 / 16;
    for (const element of [image, iframe]) {
      await expect.poll(async () => {
        const rect = await element.boundingBox();
        if (!rect) return Infinity;
        return Math.abs(rect.x + rect.width / 2 - center);
      }, { timeout: 3000 }).toBeLessThan(1);
      const rect = (await element.boundingBox())!;
      expect(Math.abs(rect.width - expectedWidth)).toBeLessThan(1);
      expect(Math.abs(rect.height - expectedHeight)).toBeLessThan(1);
      expect(rect.y + rect.height).toBeLessThanOrEqual(toolbar.y + 0.5);
      if (chat) expect(rect.x + rect.width).toBeLessThanOrEqual(chat.x + 0.5);
    }
  }

  async function checkFullscreen(height: number) {
    await checkFrame(height);
    await expect(page.getByTestId('youtube-layout')).toContainText('16:9');
    const bar = await page.getByRole('group', { name: 'Управление просмотром' }).boundingBox();
    expect(bar!.x).toBeGreaterThanOrEqual(59);
    expect(bar!.x + bar!.width).toBeLessThanOrEqual(852 - 59);
  }

  await checkFullscreen(310);
  await fullscreen.click();
  await expect(theater).toHaveAttribute('data-full', 'false');
  await expect(page.getByTestId('youtube-layout')).toHaveCount(0);
  expect((await iframe.boundingBox())!.width).toBeGreaterThan(700);
  await fullscreen.click();
  await checkFullscreen(310);
  // Safari's toolbars can collapse without another orientation change.
  await page.setViewportSize({ width: 852, height: 393 });
  await checkFullscreen(393);
  await page.getByTestId('toggle-chat-btn').click();
  await expect(page.getByTestId('chat')).toBeInViewport();
  await checkFrame(393);
  const lastLayout = () => page.evaluate(() => {
    const diag = (window as unknown as {
      __watchTogetherDiagnostics: { exportReport(): { events: { type: string; data?: Record<string, number> }[] } };
    }).__watchTogetherDiagnostics;
    return diag.exportReport().events.filter(e => e.type === 'youtube:layout').at(-1)?.data;
  });
  const chatFrame = (await iframe.boundingBox())!;
  await expect.poll(lastLayout).toMatchObject({ height: chatFrame.height });
  await page.getByTestId('close-chat-btn').click();
  // iPhone Safari can resize and then pan just the visual viewport.
  await page.setViewportSize({ width: 896, height: 331 });
  await checkFrame(331, 896);
  async function setView(width: number, height: number, offsetLeft: number, event: 'resize' | 'scroll') {
    await page.evaluate(({ width, height, offsetLeft, event }) => {
      const view = window.visualViewport!;
      for (const [key, value] of Object.entries({ width, height, offsetLeft, scale: 896 / width })) {
        Object.defineProperty(view, key, { configurable: true, value });
      }
      view.dispatchEvent(new Event(event));
    }, { width, height, offsetLeft, event });
    await expect(page.locator('html')).toHaveCSS('--vvh', height + 'px');
    await checkFrame(height, width, offsetLeft);
    await expect.poll(lastLayout).toMatchObject({ viewportWidth: width, theaterWidth: width, offsetLeft });
    const data = (await lastLayout())!;
    expect(Math.abs(data.left - data.right)).toBeLessThan(1);
  }
  await setView(592, 219, 175, 'resize');
  await setView(592, 219, 80, 'scroll');
  await setView(896, 331, 0, 'resize');
  expect(await original!.evaluate(el => el.isConnected)).toBe(true);
});
