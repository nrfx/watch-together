# План разработки: сайт для совместного просмотра видео вдвоём

Основан на [PROMPT.md](file:///home/antigravity/upload/e6d82f19-35e1-4e32-8fd4-a7454c989d74/PROMPT.md) и исследовании [docs/research.md](./research.md).

**Правила выполнения:**
- Каждый этап разбивается на атомарные задачи с целью, списком файлов, контрактом (типы/API) и проверяемым критерием готовности.
- Задача считается готовой только после реального запуска проверок (`typecheck`, тесты, браузер в двух окнах).
- После каждого этапа — git-коммит, краткий отчёт по-русски и ожидание «дальше».
- Интерфейс и вся документация — на русском языке.

---

## Согласованные уточнения по стеку и окружению

1. **Директория проекта:** `/home/antigravity/watch-together` (отдельный git-репозиторий, чтобы не засорять домашнюю директорию `/home/antigravity`).
2. **Иконки:** `@lucide/svelte@1.96.0` вместо устаревшего `lucide-svelte` (официально deprecated на npm, не поддерживает Svelte 5).
3. **Node.js:** `engines.node: ">=22.12.0"` (в VM установлен `v22.23.5`), в Docker-образе — `node:24-alpine` (LTS до апреля 2028 г.; Node 22 достигает EOL в апреле 2027 г.).
4. **Безопасность YouTube:** обязательный `Referrer-Policy: strict-origin-when-cross-origin` в Helmet и на YouTube-iframe (требование YouTube с июля 2025 г. против ошибки `153`).

---

## Этап 0. Исследование и план (текущий этап)

- Установка скиллов `deep-research` и `gemini-frontend-design` из `https://github.com/google-gemini/demolab`.
- Параллельное исследование API плееров, версий пакетов, iOS/PWA и ассетов чата → [docs/research.md](./research.md).
- Подготовка данного плана → [docs/plan.md](./plan.md).
- Первый git-коммит, отчёт и ожидание подтверждения плана перед началом кода.

---

## Этап 1. Каркас, комнаты и синхронизация на `<video>` (ворота качества)

> **Правило этапа:** не переходить к этапу 2, пока синхронизация двух окон на локальном тестовом `.mp4` не работает стабильно (задержка паузы < 0,5 с, расхождение < 0,5 с).

### Задача 1.1: Монорепозиторий и базовая конфигурация
- **Цель:** настроить pnpm-воркспейс с TypeScript `strict` и всеми инструментами разработки/тестирования.
- **Файлы:** `pnpm-workspace.yaml`, `package.json`, `tsconfig.base.json`, `.env.example`, `packages/shared/package.json`, `packages/shared/tsconfig.json`, `apps/server/package.json`, `apps/server/tsconfig.json`, `apps/web/package.json`, `apps/web/tsconfig.json`, `apps/web/vite.config.ts`, `apps/web/index.html`, `apps/web/src/app.css`.
- **Контракт:** единые скрипты в корне (`pnpm typecheck`, `pnpm test`, `pnpm build`, `pnpm test:e2e`, `pnpm dev`). Svelte 5 + Vite 8 + `@tailwindcss/vite` v4; Fastify 5 + Socket.IO 4.8 + Zod 4 + `better-sqlite3` 13.2; Vitest 5 + Playwright 1.66.
- **Критерий готовности:** `pnpm install`, `pnpm typecheck` и `pnpm build` завершаются с кодом 0 без ошибок.

### Задача 1.2: Общие типы, схемы Zod v4, позиция и базовый парсер URL
- **Цель:** зафиксировать единый контракт между клиентом и сервером в `packages/shared`.
- **Файлы:** `packages/shared/src/types.ts`, `packages/shared/src/events.ts`, `packages/shared/src/schemas.ts`, `packages/shared/src/position.ts`, `packages/shared/src/parseVideoUrl.ts`, `packages/shared/src/index.ts`, тесты `packages/shared/src/*.test.ts`.
- **Контракт:**
  ```ts
  type VideoSourceKind = 'html5' | 'hls' | 'youtube' | 'vk' | 'rutube' | 'external';
  type VideoSource = {
    kind: VideoSourceKind;
    url: string;
    embedUrl?: string;
    videoId?: string;
    hash?: string;        // VK hash или Rutube p
    startSec?: number;
    originalInput: string;
  };
  type ParticipantStatus = 'in_room' | 'watching' | 'buffering' | 'ad' | 'disconnected';
  type RoomState = {
    seq: number;
    source: VideoSource | null;
    playing: boolean;
    anchorPositionSec: number;
    anchorServerMs: number;
    rate: number;
    waitingFor: string[];
  };
  ```
  `computeTargetPosition(state, serverNowMs)`:
  `playing && waitingFor.length === 0 ? Math.max(0, anchorPositionSec + ((serverNowMs - anchorServerMs) / 1000) * rate) : anchorPositionSec`.
  Zod v4 схемы для всех клиентских и серверных событий (`z.url()`, `{ error }`, `err.issues`).
- **Критерий готовности:** `pnpm --filter @wt/shared test` (Vitest) и `typecheck` проходят зелёными.

### Задача 1.3: Сервер, SQLite, комнаты и авторитетный `SyncEngine`
- **Цель:** поднять Fastify + Socket.IO сервер с хранением комнат в SQLite (WAL), хешированием паролей и единым источником истины состояния.
- **Файлы:** `apps/server/src/index.ts`, `apps/server/src/config.ts`, `apps/server/src/db/sqlite.ts`, `apps/server/src/db/migrations.ts`, `apps/server/src/security/password.ts`, `apps/server/src/rooms/roomRepository.ts`, `apps/server/src/rooms/roomRoutes.ts`, `apps/server/src/sync/syncEngine.ts`, `apps/server/src/sync/socketHandlers.ts`, тесты `apps/server/src/sync/syncEngine.test.ts` и `roomRepository.test.ts`.
- **Контракт:**
  - Генерация `roomId` криптостойким генератором длиной ≥ 16 символов (`crypto.randomBytes`).
  - Опциональный пароль комнаты: `crypto.scrypt` с солью и `timingSafeEqual` (хранится только хеш).
  - Лимит участников: по умолчанию 2 (настраивается).
  - REST API: `POST /api/rooms`, `GET /api/rooms/:roomId/meta`, `POST /api/rooms/:roomId/verify`, `GET /api/health`.
  - Socket.IO: `sync:ping` / `sync:pong` (возвращает `serverMs`), `room:join` (возвращает полный снимок `RoomState` + список участников), `sync:command` (`play` | `pause` | `seek` | `load` с `baseSeq`; при устаревшем `baseSeq` отклоняется и клиенту возвращается актуальное состояние), `sync:buffering`, `sync:ad`, `sync:waiting:override` («Продолжить без ожидания»), `participant:status`.
  - При каждом изменении `waitingFor` сервер пересчитывает `anchorPositionSec` и `anchorServerMs` и увеличивает `seq`.
- **Критерий готовности:** unit/integration-тесты `SyncEngine` (monotonic `seq`, stale `baseSeq`, пересчёт якоря при `waitingFor`, `ad`, override, пароли, лимит 2 участников) и `typecheck` зелёные.

### Задача 1.4: Ядро синхронизации и `Html5PlayerAdapter` на клиенте
- **Цель:** реализовать точные часы, защиту от эха, коррекцию дрейфа, детектор буферизации и адаптер HTML5/HLS.
- **Файлы:** `apps/web/src/lib/socket/client.ts`, `apps/web/src/lib/sync/clockSync.ts`, `apps/web/src/lib/sync/echoGuard.ts`, `apps/web/src/lib/sync/driftController.ts`, `apps/web/src/lib/sync/bufferingMonitor.ts`, `apps/web/src/lib/sync/syncController.ts`, `apps/web/src/lib/players/types.ts`, `apps/web/src/lib/players/html5Adapter.ts`, тесты `apps/web/src/lib/sync/*.test.ts`.
- **Контракт:**
  - `ClockSync`: 5 `ping/pong`, выбирает минимальный RTT, вычисляет `offsetMs = serverMs - (t0 + rtt / 2)`, повторяет каждые 30 с.
  - `EchoGuard`: подавляет исходящие события плеера при применении удалённого состояния (окно подавления + сравнение ожидаемого действия), предотвращая бесконечную петлю пауза/плей.
  - `DriftController`: проверка раз в 1 с. Для HTML5/HLS: `0,3–2 с` → `playbackRate` (`0,95–1,05`), `> 2 с` → `seek`, минимальный интервал между принудительными `seek` ≥ 3 с; при `ad` или `waitingFor` — не корректировать время.
  - `BufferingMonitor`: если буферизация длится > 1,5 с, отправляет `sync:buffering(true)`.
  - `Html5PlayerAdapter`: `<video playsinline>`, динамический `import('hls.js')` (приоритет `Hls.isSupported()`, fallback `canPlayType('application/vnd.apple.mpegurl')`), recovery `MEDIA_ERROR` с cooldown 5 с, `hls.destroy()` при смене источника/размонтировании.
  - `visibilitychange`: при возврате на вкладку повторная синхронизация часов и состояния.
- **Критерий готовности:** unit-тесты на `ClockSync`, `EchoGuard` (в т.ч. сценарий цикличного pause/play), `DriftController` (пороги 0,3/2 с, кулдаун 3 с) и `BufferingMonitor` (1,5 с) проходят зелёными.

### Задача 1.5: Базовые маршруты `Home` и `Room`, тестовый `.mp4` и E2E
- **Цель:** собрать рабочий сквозной прототип комнат и проверить синхронизацию в двух независимых браузерных контекстах.
- **Файлы:** `apps/web/src/routes/Home.svelte`, `apps/web/src/routes/Room.svelte`, `apps/web/src/lib/profile.ts`, `apps/web/src/App.svelte`, `apps/web/src/main.ts`, `apps/server/src/media/testVideo.ts` (или `apps/web/public/test-video.mp4` через Range-поддержку), `tests/e2e/sync.spec.ts`, `playwright.config.ts`.
- **Контракт:**
  - Профиль (имя + эмодзи-аватар) хранится в `localStorage`.
  - Вход в `/r/:roomId`, запрос пароля если установлен.
  - Статусы партнёра: в комнате, смотрит, буферизует, реклама, отключился.
  - Кнопка «Присоединиться к просмотру» (политика автозапуска); если `play()` всё же отклонён — крупная кнопка воспроизведения.
  - Плашка «Ждём партнёра» + «Продолжить без ожидания», а также кнопка «Подожди меня».
- **Критерий готовности:** Playwright E2E с **двумя контекстами** на локальном `.mp4` проходит: `play`, `pause` (< 0,5 с до партнёра), `seek` (расхождение < 0,5 с), переподключение, смена источника.

---

## Этап 2. Адаптеры YouTube, VK Видео, Rutube и полный разбор ссылок

### Задача 2.1: Полный `parseVideoUrl` (URL и `<iframe>`)
- **Цель:** распарсить все поддерживаемые форматы ссылок и embed-кодов без выполнения произвольного HTML.
- **Файлы:** `packages/shared/src/parseVideoUrl.ts`, `packages/shared/src/parseVideoUrl.test.ts`.
- **Контракт:** из `<iframe>` извлекается только атрибут `src` с декодированием HTML-сущностей (`&amp;`). Поддерживаются:
  - YouTube: `watch?v=`, `youtu.be/`, `shorts/`, `live/`, `embed/`, `youtube-nocookie.com/embed/`, `m.youtube.com`, `music.youtube.com`, `t=`, `start=`.
  - VK: `<iframe>`, `video_ext.php` / `video_embed.php` (с сохранением `hash`), `?z=video...` / `?z=clip...`, `/video{oid}_{id}`, `/clip{oid}_{id}`, `/playlist/.../video...` на `vk.com`, `vk.ru`, `vkvideo.ru`.
  - Rutube: `/video/{id}/`, `/shorts/{id}/`, `/video/private/{id}/?p={key}`, `/play/embed/{id}/?p={key}`, `t=`.
  - Прямые `.mp4`, `.webm`, `.m3u8` (с проверкой `http(s)`).
  - Любой другой `http(s)` URL → `kind: 'external'` (ручной режим).
- **Критерий готовности:** Vitest покрывает все перечисленные форматы, приватные ключи, таймкоды, `<iframe>` и попытки XSS (`javascript:`, лишние атрибуты).

### Задача 2.2: `YouTubeAdapter`
- **Цель:** синхронизация видео YouTube через официальный IFrame Player API.
- **Файлы:** `apps/web/src/lib/players/youtubeAdapter.ts`, `apps/web/src/lib/players/youtubeAdapter.test.ts`.
- **Контракт:** ленивая загрузка `https://www.youtube.com/iframe_api`; `playsinline: 1`, `enablejsapi: 1`, `origin`, `rel: 0`, `iv_load_policy: 3`; `referrerpolicy="strict-origin-when-cross-origin"`. Опрос `getCurrentTime()` (~300 мс) для детекта пользовательского `seek` (официального события нет). Учёт особенности `seekTo` (запускает видео, если оно не на паузе). Дрейф: `seek` при `> 1,5 с` с кулдауном ≥ 3 с. Обработка `onError` (`2`, `5`, `100`, `101`, `150`, `153`) и `onAutoplayBlocked` с понятными русскими сообщениями. Эвристика рекламы по резкой смене `getDuration()`.
- **Критерий готовности:** unit-тесты с моком `YT.Player` + проверка в браузере на реальной ссылке YouTube и на ролике с запретом встраивания.

### Задача 2.3: `VkAdapter`
- **Цель:** синхронизация VK Видео через `video_ext.php?js_api=1` и `videoplayer.js`.
- **Файлы:** `apps/web/src/lib/players/vkAdapter.ts`, `apps/web/src/lib/players/vkAdapter.test.ts`.
- **Контракт:** ленивая загрузка `https://vkvideo.ru/js/api/videoplayer.js`; `js_api=1` с первой загрузки iframe и сохранение `hash`; вызов `VK.VideoPlayer(iframe)` после `iframe.onload`; при смене видео — `destroy()` и полное пересоздание `<iframe>` (из-за фиксации `origin` в `videoplayer.js`). События в точном camelCase (`started` + `resumed`, `paused`, `seeked`, `ended`, `timeupdate`, `adStarted`, `adCompleted`, `autoplaySoundProhibited`, `error`). Нет `setPlaybackRate` и события буферизации (watchdog-таймер по отсутствию `timeupdate` при `playing`). Дрейф: `seek` при `> 2 с` с кулдауном ≥ 3 с. Таймаут инициализации 12 с.
- **Критерий готовности:** unit-тесты с моком `VK.VideoPlayer` + проверка в браузере на реальной ссылке VK Видео (плюс фиксация наблюдений по `errorCode`, `hash` и `timeupdate` в `docs/research.md`).

### Задача 2.4: `RutubeAdapter`
- **Цель:** синхронизация Rutube через embed-плеер и `postMessage`.
- **Файлы:** `apps/web/src/lib/players/rutubeAdapter.ts`, `apps/web/src/lib/players/rutubeAdapter.test.ts`.
- **Контракт:** `https://rutube.ru/play/embed/{id}` (для приватных `/{id}/?p={key}`), `allow="clipboard-write; autoplay"`. Строгая проверка `event.origin === 'https://rutube.ru'` и `event.source === iframe.contentWindow`. Команды JSON-строкой после `player:ready` (`player:play`, `player:pause`, `player:setCurrentTime`). События `player:changeState`, `player:currentTime` (детект seek по скачку), `player:durationChange`, `player:adStart`/`player:adEnd`/`player:rollState`, `player:volumeChange` (`Number(...)`), `player:playComplete`, `player:error`, watchdog буферизации (так как `player:buffering` отдаёт только интервалы `range`), fallback-таймер автозапуска. Дрейф: `seek` при `> 1,5 с` с кулдауном ≥ 3 с.
- **Критерий готовности:** unit-тесты + проверка в браузере на реальной ссылке Rutube (включая проверку поведения `player:setCurrentTime` на паузе).

### Задача 2.5: Ленивая фабрика адаптеров и проверка бюджета
- **Цель:** подключать адаптеры и `hls.js` исключительно через динамический `import()`.
- **Файлы:** `apps/web/src/lib/players/createPlayerAdapter.ts`, интеграция в `Room.svelte`.
- **Критерий готовности:** все 3 реальных видео (YouTube, VK, Rutube) проверены в браузере, понятные ошибки при запрете встраивания работают, начальный JS-бандл без плееров ≤ 150 КБ gzip (`pnpm build` + замер `gzip -c`).

---

## Этап 3. Чат, эмодзи, стикеры и реакции

### Задача 3.1: Серверная история чата, события и лимиты
- **Цель:** хранить сообщения и метаданные стикеров в SQLite, рассылать текст, «печатает…», статусы доставки, реакции и системные события.
- **Файлы:** `apps/server/src/chat/chatRepository.ts`, `apps/server/src/chat/chatHandlers.ts`, `packages/shared/src/schemas.ts`, `packages/shared/src/events.ts`, тесты `apps/server/src/chat/chatRepository.test.ts`.
- **Контракт:**
  - Таблицы `messages` (`id`, `room_id`, `client_msg_id`, `sender_id`, `sender_name`, `sender_avatar`, `kind`: `'text' | 'sticker' | 'system'`, `body`, `sticker_url`, `created_at_ms`) и `custom_stickers`.
  - События: `chat:send` (ack со статусом `delivered` и `serverId`), `chat:history` (пагинация), `chat:typing`, `reaction:send` / `reaction:burst` (`❤️`, `😂`, `😮`, `😢`, `🔥`).
  - Системные сообщения при паузе, перемотке и смене видео.
  - Zod-валидация длины и частоты (rate limit на сокете).
- **Критерий готовности:** unit/integration-тесты репозитория и лимитов частоты зелёные.

### Задача 3.2: Локальные эмодзи и анимированные стикеры Noto Emoji
- **Цель:** ноль внешних CDN-запросов для эмодзи и стикеров.
- **Файлы:** `scripts/fetch-noto-stickers.mjs`, `apps/web/public/stickers/*.webp`, `apps/web/src/lib/chat/stickers.ts`, `apps/web/src/lib/chat/EmojiPicker.svelte`, `THIRD_PARTY_NOTICES.md`.
- **Контракт:**
  - `emoji-picker-element` с `emoji-picker-element/i18n/ru_RU` и `emoji-picker-element-data/ru/cldr/data.json?url` (ленивый импорт при открытии пикера).
  - 36 анимированных стикеров Noto Emoji (`512.webp`), скачанных локально в `apps/web/public/stickers/`, `loading="lazy"`.
  - Атрибуция CC BY 4.0 (*«Noto Animated Emoji by Google»* + ссылка на лицензию) в `THIRD_PARTY_NOTICES.md` и в футере/окне «О приложении».
- **Критерий готовности:** в Network DevTools при открытии эмодзи и стикеров нет ни одного запроса на сторонние CDN; стикеры анимируются и грузятся лениво.

### Задача 3.3: Загрузка пользовательских стикеров (PNG/WebP ≤ 512 КБ)
- **Цель:** безопасная загрузка своих стикеров с проверкой типа по содержимому файла (magic bytes).
- **Файлы:** `apps/server/src/chat/stickerRoutes.ts`, `apps/server/src/security/fileValidation.ts`, тесты `apps/server/src/security/fileValidation.test.ts`.
- **Контракт:** `POST /api/stickers` (`@fastify/multipart`, лимит 512 КБ), проверка `fileTypeFromBuffer` из `file-type@22` — разрешены только `image/png` и `image/webp`; безопасное случайное имя файла (UUID), отдача с `X-Content-Type-Options: nosniff`.
- **Критерий готовности:** тесты подтверждают, что SVG/HTML/EXE, переименованные в `.png`, и файлы > 512 КБ отклоняются с 400/413; валидные PNG/WebP сохраняются и отображаются в чате.

### Задача 3.4: UI чата и всплывающие реакции
- **Цель:** реализовать чат в реальном времени без `{@html}` и плавающие реакции поверх видео.
- **Файлы:** `apps/web/src/lib/chat/ChatPanel.svelte`, `apps/web/src/lib/chat/ReactionOverlay.svelte`, `apps/web/src/lib/chat/chatStore.svelte.ts`, `tests/e2e/chat.spec.ts`.
- **Контракт:** текст, время, статус доставки (отправлено / доставлено), «печатает…», системные сообщения, ленивый пикер эмодзи/стикеров, загрузка своего стикера, 5 быстрых реакций, всплывающих поверх видео у обоих участников (анимация только `transform`/`opacity`). Ни одного `{@html}`.
- **Критерий готовности:** Playwright E2E в двух окнах проверяет обмен сообщениями, сохранение истории после reload, «печатает…», отправку стикера, системные сообщения и всплывающие реакции.

---

## Этап 4. Дизайн (`gemini-frontend-design`), мобильная версия и PWA

### Задача 4.1: Дизайн-система «уютный домашний кинотеатр на двоих»
- **Цель:** применить скилл `gemini-frontend-design` и все требования раздела 8 `PROMPT.md`.
- **Файлы:** `apps/web/src/app.css` (токены `@theme`), локальные шрифты (`@fontsource-variable/*` с кириллицей, макс. 2 семейства, `tabular-nums` для таймкодов), компоненты `Home.svelte`, `Room.svelte`, `TopBar.svelte`, `StatusState.svelte` (пустые состояния, загрузка, ошибки, потеря связи).
- **Контракт:** тёмная тема по умолчанию (глубокие графитовые/угольные кинозальные поверхности, не фиолетовый неон), тёплый янтарный/кинотеатральный акцент, без стеклянных карточек везде; иконки только `@lucide/svelte`; макс. 3 размера шрифта в теле страницы (бренд и H1 отдельно); анимации короткие (`140–240 ms`), только `transform`/`opacity`, поддержка `prefers-reduced-motion`; интерфейс убирается при просмотре, чтобы видео было главным.
- **Критерий готовности:** аудит чек-листа `gemini-frontend-design` и раздела 8 `PROMPT.md` пройден (шрифты локально, кириллица, нет `{@html}`, нет `transition-all`).

### Задача 4.2: Адаптация десктоп / телефон (портрет и ландшафт) и Fullscreen
- **Цель:** идеальный сценарий «один с компьютера, другой с телефона».
- **Файлы:** `apps/web/src/lib/mobile/visualViewport.ts`, `apps/web/src/lib/mobile/fullscreen.ts`, обновление `Room.svelte` и `ChatPanel.svelte`.
- **Контракт:**
  - Десктоп: плеер слева, сворачиваемый чат справа (~340 px).
  - Телефон портрет: плеер сверху, чат снизу; `100dvh` + `window.visualViewport` (`--vvh`), клавиатура не перекрывает ввод и не сдвигает плеер.
  - Телефон ландшафт: видео на весь экран, чат полупрозрачным слоем по кнопке.
  - Fullscreen разворачивает общий контейнер (плеер + чат); на iPhone (где `requestFullscreen` недоступен) — CSS-псевдополный экран.
  - Зоны нажатия ≥ 44 × 44 px, учёт `env(safe-area-inset-*)`.
- **Критерий готовности:** проверка раскладки в Playwright на 3 вьюпортах: десктоп (`1280×800`), телефон портрет (`390×844` + симуляция уменьшения `visualViewport` под клавиатуру), телефон ландшафт (`844×390`).

### Задача 4.3: PWA
- **Цель:** установка приложения на главный экран (iOS и Android).
- **Файлы:** `apps/web/public/icons/*.png`, `apps/web/vite.config.ts` (`vite-plugin-pwa@2.0.0`), `apps/web/index.html` (русские мета-теги, `apple-touch-icon`, `theme-color`).
- **Контракт:** русский манифест (`name`, `short_name`, `display: standalone`, иконки 192/512/maskable), корректная стратегия кэширования без кэширования `/api/*` и `/socket.io/*`.
- **Критерий готовности:** production-сборка генерирует валидный манифест и service worker; нет ошибок в консоли.

### Задача 4.4: Визуальная критика и бюджет бандла
- **Цель:** просмотреть реальные скриншоты всех ключевых экранов и исправить недочёты за один проход.
- **Критерий готовности:** сняты и просмотрены скриншоты (Home, Room десктоп, Room мобильный портрет, Room мобильный ландшафт, пустое состояние/ошибка); нет горизонтального переполнения и обрезанного текста; начальный JS без плееров ≤ 150 КБ gzip.

---

## Этап 5. Ручной режим, безопасность, Docker, деплой и `README.md`

### Задача 5.1: Ручной режим (`external`)
- **Цель:** совместный просмотр сайтов, где нельзя управлять чужим iframe.
- **Файлы:** `apps/web/src/lib/players/externalAdapter.ts`, `apps/web/src/components/ManualSyncBar.svelte`, интеграция в `SyncEngine` и `Room.svelte`.
- **Контракт:** iframe с `sandbox="allow-scripts allow-same-origin allow-presentation"`, кнопка «Открыть в новой вкладке», честное уведомление об отсутствии автосинхронизации, общий серверный отсчёт `3-2-1`, общий таймер, сигналы «Пауза» / «Продолжаем». Без извлечения потоков, обхода защиты и проксирования видео.
- **Критерий готовности:** unit- и E2E-тест общего отсчёта 3-2-1, таймера и сигналов между двумя окнами.

### Задача 5.2: Харденинг безопасности
- **Цель:** полная защита HTTP/WS поверхности и CSP.
- **Файлы:** `apps/server/src/security/headers.ts`, `apps/server/src/security/rateLimit.ts`, `.env.example`, тесты безопасности.
- **Контракт:** `@fastify/helmet` с `Referrer-Policy: strict-origin-when-cross-origin` и CSP из [docs/research.md](./research.md), `@fastify/rate-limit`, аудит grep на отсутствие `{@html}` с пользовательскими данными и захардкоженных секретов.
- **Критерий готовности:** проверка заголовков `curl -I` подтверждает CSP и `Referrer-Policy`; все тесты и `typecheck` зелёные.

### Задача 5.3: Docker, Caddy и `README.md`
- **Цель:** воспроизводимый деплой с HTTPS и полная инструкция на русском.
- **Файлы:** `Dockerfile` (multi-stage `node:24-alpine`), `docker-compose.yml`, `Caddyfile` (`caddy:2.11.9-alpine`), `scripts/check-ports.sh`, `README.md`.
- **Контракт:** перед деплоем обязательная проверка занятых портов и сервисов (`scripts/check-ports.sh`); существующие сервисы на сервере не трогать без разрешения пользователя. `volume` для SQLite и загруженных стикеров. HTTPS и WebSocket через Caddy. `README.md` на русском с инструкцией локального запуска, переменных окружения, деплоя, резервного копирования SQLite и атрибуцией Noto Animated Emoji (CC BY 4.0).
- **Критерий готовности:** проверка `docker build` / `docker compose config` (если доступно в окружении), финальный прогон всех `typecheck`, `test`, `test:e2e`.

---

## Этап 6. Демонстрация экрана через WebRTC *(только по отдельной просьбе)*

- Не выполняется до явного запроса пользователя.
- При запуске: собственный TURN-сервер `coturn`, трансляция только с компьютера (`getDisplayMedia`), телефон работает как зритель, явное предупреждение о возможном чёрном экране на DRM-защищённом видео.
