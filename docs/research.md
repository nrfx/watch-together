# Техническое исследование (Этап 0)

**Дата проверки:** 28 декабря 2026 г.

## 1. Краткое резюме

Проверены официальные API плееров (YouTube IFrame Player API, VK Видео `videoplayer.js`, Rutube `postMessage` API, HTML5/`hls.js`), поведение мобильного iOS Safari/PWA, локальные ассеты чата (`emoji-picker-element` и Noto Animated Emoji) и актуальные стабильные версии всех пакетов стека в npm. Выявлено несколько критических ограничений, которые напрямую влияют на архитектуру: обязательный `Referrer-Policy: strict-origin-when-cross-origin` для предотвращения ошибки YouTube `153`, отсутствие `setPlaybackRate` и события буферизации в VK Видео (а также фиксация `origin` в `videoplayer.js`), путь `emoji-picker-element/i18n/ru_RU` (вместо несуществующего `i18n/ru`), депрекация `lucide-svelte` в пользу `@lucide/svelte` и ключевые ломающие изменения Zod v4.

---

## 2. Актуальные стабильные версии стека (на 28.12.2026)

### Runtime и пакетный менеджер

| Компонент | Версия / Статус на 28.12.2026 | Примечания | Источник |
| --- | --- | --- | --- |
| **Node.js 26** (Lithium) | **Active LTS** (с 28.10.2026, EOL 30.04.2029) | **Выбрана:** установлена в VM (`v26.15.1`) и используется в Docker (`node:26-alpine`) | [nodejs/Release schedule.json](https://github.com/nodejs/Release/blob/main/schedule.json) |
| **Node.js 24** (Krypton) | **Maintenance LTS** (EOL 30.04.2028) | Не используется (выбран Node 26) | [nodejs/Release schedule.json](https://github.com/nodejs/Release/blob/main/schedule.json) |
| **Node.js 22** (Jod) | **Maintenance LTS** (EOL 30.04.2027) | Не используется (EOL в апреле 2027 г.) | [nodejs/Release schedule.json](https://github.com/nodejs/Release/blob/main/schedule.json) |
| **Node.js 20** (Iron) | **End of Life** (30.04.2026) | Не использовать | [nodejs/Release schedule.json](https://github.com/nodejs/Release/blob/main/schedule.json) |
| **pnpm** | `12.31.0` (`engines.node: >=18`) | Установлен в VM (`12.31.0`) | npm registry |

**Решение по Node.js:** указать `engines.node: ">=26"` во всех пакетах, использовать `v26.15.1` (Active LTS) в VM и `node:26-alpine` в продакшн Dockerfile.

### Пакеты npm

| Слой | Пакет | Актуальная версия | Ограничения / peer / примечания |
| --- | --- | --- | --- |
| Frontend | `svelte` | `5.63.0` | `engines.node: >=18` ([npm](https://www.npmjs.com/package/svelte)) |
| Frontend | `vite` | `8.4.6` | `engines.node: ^20.19.0 \|\| >=22.12.0` |
| Frontend | `@sveltejs/vite-plugin-svelte` | `7.4.0` | peer: `vite ^8.0.0`, `svelte ^5.46.4`; `node ^20.19 \|\| ^22.12 \|\| >=24` |
| Frontend | `svelte-check` | `4.8.2` | peer: `svelte ^4 \|\| ^5`, `typescript ^5 \|\| ^6 \|\| ^7.1.0` |
| Общее | `typescript` | `7.1.2` | `latest` в npm; при несовместимости сторонних плагинов допустим откат на `5.x`/`6.x` |
| Frontend | `tailwindcss` | `4.3.5` | CSS-first конфигурация через `@import "tailwindcss"` и `@theme` ([npm](https://www.npmjs.com/package/tailwindcss)) |
| Frontend | `@tailwindcss/vite` | `4.3.5` | peer: `vite ^5.2 \|\| ^6 \|\| ^7 \|\| ^8`, без `tailwind.config.js` ([docs](https://tailwindcss.com/docs/installation/using-vite)) |
| Frontend | **`@lucide/svelte`** | **`1.96.0`** | **Использовать этот пакет!** peer: `svelte ^5` ([npm](https://www.npmjs.com/package/@lucide/svelte), [docs](https://lucide.dev/guide/packages/lucide-svelte)) |
| Frontend | ~~`lucide-svelte`~~ | `1.0.1` | **НЕ использовать: deprecated** на npm (`Please use @lucide/svelte instead`) ([npm](https://www.npmjs.com/package/lucide-svelte)) |
| Frontend | `hls.js` | `1.7.5` | Поддержка `preferManagedMediaSource: true` ([repo](https://github.com/video-dev/hls.js)) |
| Frontend | `emoji-picker-element` | `1.30.2` | Custom element `<emoji-picker>`; `emoji-picker-element/svelte` deprecated |
| Frontend | `emoji-picker-element-data` | `1.9.0` | Локальный `ru/cldr/data.json` и `ru/emojibase/data.json` ([npm](https://www.npmjs.com/package/emoji-picker-element-data)) |
| Frontend | `vite-plugin-pwa` | `2.0.0` | peer: `vite ^3.1 .. ^8`, `engines.node: >=20.19.0` |
| Backend | `fastify` | `5.12.10` | Основной HTTP-фреймворк |
| Backend | `@fastify/cors` | `11.4.3` | CORS для Fastify 5 |
| Backend | `@fastify/helmet` | `13.2.1` | CSP и `Referrer-Policy` |
| Backend | `@fastify/rate-limit` | `11.3.1` | Лимиты частоты HTTP-запросов |
| Backend | `@fastify/static` | `11.0.0` | Раздача статики и загруженных стикеров |
| Backend | `@fastify/multipart` | `10.1.10` | Загрузка пользовательских стикеров до 512 КБ |
| Общее | `socket.io` / `socket.io-client` | `4.8.4` | `engines.node: >=10.2.0` |
| Общее | `zod` | `4.6.7` | **Zod v4 стабильна по умолчанию** ([npm](https://www.npmjs.com/package/zod), [docs](https://github.com/colinhacks/zod/blob/main/packages/docs/content/v4/index.mdx)) |
| Backend | `better-sqlite3` | `13.2.0` | `engines.node: >=22`; проверен готовый N-API бинарник в `prebuilds/` (`linux-x64.node`, `linuxmusl-x64.node` и др.) на `node v26.15.1`, SQLite `3.54.1`, сборка через `node-gyp` не требуется ([v13.0.0](https://github.com/WiseLibs/better-sqlite3/releases/tag/v13.0.0), [v13.2.0](https://github.com/WiseLibs/better-sqlite3/releases/tag/v13.2.0)) |
| Backend | `@types/better-sqlite3` | `9.6.0` | Типы TypeScript |
| Backend | `file-type` | `22.4.0` | `engines.node: >=22`; проверка magic bytes загружаемых файлов |
| Dev | `tsx` | `4.23.16` | Запуск TS-скриптов / dev-сервера |
| Тесты | `vitest` | `5.1.2` | peer: `vite ^6.4 \|\| ^7 \|\| ^8`, `node ^22.12 \|\| ^24 \|\| >=26` |
| Тесты | `@playwright/test` | `1.66.1` | `engines.node: >=20` |
| Прокси | **Caddy** (`caddy:2.11.9-alpine`) | `v2.11.9` | Встроенное проксирование WebSocket в `reverse_proxy`; при reload закрывает активные WS (настраивается `stream_timeout` / `stream_close_delay`) ([release](https://github.com/caddyserver/caddy/releases/tag/v2.11.9), [docs](https://github.com/caddyserver/website/blob/master/src/docs/markdown/caddyfile/directives/reverse_proxy.md)) |

### Критические изменения Zod v4 (`4.6.7`)

Проверено по [Zod v4 Migration Guide](https://github.com/colinhacks/zod/blob/main/packages/docs/content/v4/changelog.mdx) и [Error Formatting Docs](https://github.com/colinhacks/zod/blob/main/packages/docs/content/error-formatting.mdx):

- Требуется `"strict": true` в `tsconfig.json`.
- Строковые форматы вынесены на верхний уровень: использовать `z.url()`, `z.email()`, `z.uuid()`, `z.ipv4()`, `z.iso.datetime()` (`z.string().url()` устарел; `z.string().ip()` удалён).
- Кастомизация ошибок: единый параметр `{ error: "..." }` или `{ error: (issue) => "..." }` вместо удалённых `invalid_type_error`, `required_error`, `errorMap` и устаревшего `message`.
- У `ZodError` **удалены** `.errors` и `.formErrors` — читать `err.issues`. Вместо устаревших `.format()` и `.flatten()` использовать `z.treeifyError(err)`, `z.flattenError(err)`, `z.prettifyError(err)`.
- `z.enum(MyEnum)` вместо устаревшего `z.nativeEnum()`.
- `.extend(Other.shape)` или спред `{ ...A.shape, ...B.shape }` вместо устаревшего `.merge()`.
- `z.array(T).nonempty()` выводит тип `T[]`, а не кортеж `[T, ...T[]]`.
- `z.coerce.*` имеет входной тип `unknown`.

### Tailwind CSS v4 + Vite

Проверено по [Tailwind CSS Vite Docs](https://tailwindcss.com/docs/installation/using-vite) и [Theme Variables](https://github.com/tailwindlabs/tailwindcss.com/blob/main/src/docs/theme.mdx):

- Подключается плагином `@tailwindcss/vite` в `vite.config.ts`, без `tailwind.config.js` и PostCSS.
- В `src/app.css`: `@import "tailwindcss";` и блок `@theme { ... }` на верхнем уровне (создаёт и утилиты, и CSS-переменные `var(--...)`).
- `:root` оставлять только для динамических runtime-переменных (например `--vvh`), которые не должны порождать utility-классы.

---

## 3. YouTube IFrame Player API

**Официальные источники:**
- [IFrame Player API Reference](https://developers.google.com/youtube/iframe_api_reference)
- [Embedded Players & Player Parameters](https://developers.google.com/youtube/player_parameters)
- [API Client Identity & Referrer Requirements](https://developers.google.com/youtube/terms/required-minimum-functionality#embedded-player-api-client-identity)
- [IFrame API Loader](https://www.youtube.com/iframe_api)

### Загрузка и инициализация

- Скрипт: `https://www.youtube.com/iframe_api`. Инспекция живого загрузчика подтверждает: он динамически вставляет `https://www.youtube.com/s/player/<hash>/www-widgetapi.vflset/www-widgetapi.js`, пробрасывает `nonce` с `document.currentScript`, создаёт Trusted Types policy `"youtube-widget-api"` и использует `YTConfig = {"host":"https://www.youtube.com"}`.
- Колбэк готовности: `window.onYouTubeIframeAPIReady` (или `YT.ready(fn)`).
- Конструктор: `new YT.Player(elementOrId, { width, height, videoId, playerVars, events })`.
- Минимальный размер вьюпорта: `200 × 200 px` (рекомендуется не меньше `480 × 270 px` для 16:9).

### Ключевые `playerVars`

| Параметр | Значение | Назначение |
| --- | --- | --- |
| `playsinline` | `1` | Обязательно для встроенного воспроизведения на iOS вместо полноэкранного плеера |
| `enablejsapi` | `1` | Включает JS API (обязателен при подключении к готовому `<iframe>`) |
| `origin` | `window.location.origin` | Рекомендованная защита для IFrame API |
| `rel` | `0` | Ограничивает похожие видео тем же каналом (полностью отключить нельзя с 2018 г.) |
| `iv_load_policy` | `3` | Скрывает аннотации |
| `controls` / `fs` / `disablekb` | `1` / `0` | Управление показом контролов, кнопки fullscreen и горячих клавиш |
| `autoplay` | `0` (или `1`) | Автозапуск подчиняется политикам браузера (`onAutoplayBlocked`) |
| `modestbranding`, `showinfo` | **Устарели** | Игнорируются YouTube (`modestbranding` с 15.08.2023, `showinfo` с 10.2020) |

### Точные методы для синхронизации

- `loadVideoById(videoId, startSeconds)` / `loadVideoById({ videoId, startSeconds, endSeconds })` — загружает и **сразу запускает** воспроизведение; **сбрасывает `playbackRate` в `1`**.
- `cueVideoById(videoId, startSeconds)` / объект — загружает превью без скачивания видеопотока до `playVideo()` / `seekTo()`; генерирует `CUED (5)`; сбрасывает `playbackRate` в `1`.
- `playVideo()`, `pauseVideo()` (не меняет состояние из `ENDED (0)`).
- `seekTo(seconds, allowSeekAhead)` — **критическая особенность:** если плеер на паузе, он остаётся на паузе; если в другом состоянии (`playing`, `cued`), `seekTo` **начинает воспроизведение**! При перетаскивании ползунка ставить `allowSeekAhead = false`, на отпускании — `true`.
- `getCurrentTime(): number`, `getDuration(): number` (возвращает `0` до загрузки метаданных), `getPlayerState(): number`.
- `setPlaybackRate(suggestedRate)`, `getAvailablePlaybackRates()`, `getPlaybackRate()`, `mute()`, `unMute()`, `isMuted()`, `setVolume(0..100)`, `getVolume()`, `getVideoLoadedFraction()`, `destroy()`.

### Состояния `YT.PlayerState` и события

- `YT.PlayerState`: `-1` (unstarted), `0` (`ENDED`), `1` (`PLAYING`), `2` (`PAUSED`), `3` (`BUFFERING`), `5` (`CUED`). (Значение `4` не используется.)
- События: `onReady`, `onStateChange`, `onPlaybackQualityChange`, `onPlaybackRateChange`, `onError`, `onApiChange`, `onAutoplayBlocked` (добавлено 20.11.2023 — срабатывает при блокировке автозапуска).

### Коды ошибок `onError`

| Код | Официальное значение | Обработка в UI |
| --- | --- | --- |
| `2` | Невалидный параметр (например ID не из 11 символов) | Сообщение о неверной ссылке |
| `5` | Ошибка воспроизведения в HTML5-плеере | Понятная ошибка воспроизведения |
| `100` | Видео не найдено, удалено или приватное | «Видео недоступно, удалено или скрыто» |
| `101` / `150` | Владелец запретил встраивание (`150` — то же, что `101`) | «Автор запретил встраивание этого видео» |
| **`153`** | **Добавлен 09.07.2025: отсутствует `HTTP Referer`** | **Обязательно задать `Referrer-Policy: strict-origin-when-cross-origin` на сервере (Helmet) и `referrerpolicy="strict-origin-when-cross-origin"` на `<iframe>`. Не использовать `no-referrer`!** |

### Поддерживаемые форматы URL

ID видео — 11 символов `[A-Za-z0-9_-]{11}`. Поддерживать домены `youtube.com`, `www.youtube.com`, `m.youtube.com`, `music.youtube.com`, `youtube-nocookie.com`, `www.youtube-nocookie.com`, `youtu.be`:
- `/watch?v=<ID>`
- `youtu.be/<ID>`
- `/shorts/<ID>`
- `/live/<ID>`
- `/embed/<ID>`, `/v/<ID>`
- Таймкоды: `start=<sec>` и `t=<sec | 90s | 1h2m3s>`.

### Ограничения для синхронизации

- **Нет события `seek` и нет `timeupdate`:** детектировать перемотку пользователя опросом `getCurrentTime()` каждые ~300 мс (сравнение с ожидаемым смещением `prevTime + dt * rate` и окном подавления после собственных `seekTo`).
- **Нет событий рекламы:** использовать эвристику (резкая смена `getDuration()` или сброс времени около `0` при неожиданном цикле `UNSTARTED/BUFFERING/PLAYING`) плюс явную кнопку «Подожди меня».

---

## 4. VK Видео (`video_ext.php` + `videoplayer.js`)

**Официальные источники:**
- [Документация VK Видео для разработчиков](https://dev.vk.ru/ru/widgets/video) (старый URL `vk.com/dev/video_player_js_api` редиректит на корень `dev.vk.ru/ru/?ref=old_portal`)
- Проверенные официальные скрипты (все 3 домена отдают **побайтово идентичный** файл, 3 252 байта, SHA-256 `96493bba5783a8a410033506b763ba180c4f4da5aa02ec105d74641aff4ed16a`):
  - [https://vkvideo.ru/js/api/videoplayer.js](https://vkvideo.ru/js/api/videoplayer.js)
  - [https://vk.com/js/api/videoplayer.js](https://vk.com/js/api/videoplayer.js)
  - [https://vk.ru/js/api/videoplayer.js](https://vk.ru/js/api/videoplayer.js)
- Официального npm-пакета для веб-виджета **нет** (подключается тегом `<script>`).

### Embed URL, `js_api=1` и `hash`

Проверенный регулярным выражением из самого `videoplayer.js`:
```js
/^(https?:)?\/\/([a-zA-Z0-9\-_.]+\.)?vk(video)?\.(com|ru)\/video_e(xt|mbed)\.php\?/
```
Канонический формат для новых вставок:
```text
https://vkvideo.ru/video_ext.php?oid={owner_id}&id={video_id}&js_api=1[&hash={embed_hash}][&hd={1..4}][&autoplay={0|1}][&t={seconds}]
```
- **`js_api=1` строго обязателен с первой загрузки iframe:** `VK.VideoPlayer(iframe)` синхронно бросает `Error("iframe src js_api param is missing")` при его отсутствии. Добавление параметра позже вызывает полную перезагрузку iframe.
- **`hash`** обязательно сохранять из вставленного `<iframe src="...">` и `video_ext.php` (необходим для приватных/ограниченных и части других роликов).
- **Инициализация:** вызывать `VK.VideoPlayer(iframe)` после события `load` на iframe (чтобы `{ method: "init" }` не потерялся на `about:blank`).
- **Критический баг-риск (origin lock-in):** `videoplayer.js` навсегда фиксирует `targetOrigin` на первом ответе от `iframe.contentWindow`. При смене видео **всегда** вызывать `player.destroy()` и перемонтировать новый `<iframe>`.

### Точные методы (проверены по исходнику `videoplayer.js`)

- Команды (`void`, `postMessage`): `play()`, `pause()`, `seek(time)`, `seekLive()`, `setVolume(volume)` (оптимистично ставит `muted = false`), `mute()`, `unmute()`, `setFullscreenCatch(enabled)`, `setFullscreenState(active)`.
- Синхронные геттеры (читают локальное зеркало состояния, обновляемое событиями iframe): `getVolume()`, `getQuality()`, `getCurrentTime()`, `getDuration()`, `isMuted()`, `getState()`, `getErrorCode()`.
- Подписка и очистка: `on(event, handler)`, `off(event, handler)`, `destroy()`.
- **Отсутствуют:** `setPlaybackRate()`, `getPlaybackRate()`, `setQuality()`. Следовательно, коррекция дрейфа для VK возможна **только через `seek()`** (порог > 2 с).

### Точные `VK.VideoPlayer.States` и `VK.VideoPlayer.Events`

- `States`: `"uninited"`, `"unstarted"`, `"playing"`, `"paused"`, `"ended"`, `"error"`.
- `Events` (**строго camelCase!**): `"inited"`, `"timeupdate"`, `"volumechange"`, `"qualitychange"`, `"started"`, `"resumed"`, `"paused"`, `"seeked"`, `"ended"`, `"error"`, `"adStarted"`, `"adCompleted"`, `"autoplaySoundProhibited"`, `"fullscreenEnter"`, `"fullscreenExit"`, `"fullscreenRequest"`, `"recommendationsLoaded"`, `"recommendationClicked"`.
- Каждое событие получает базовый объект `{ state, volume, muted, time, duration, quality, errorCode }`. Для `inited` добавляется `{ videoId }`, для `adStarted` / `adCompleted` — `{ section }`.
- **Нюансы синхронизации:**
  - Слушать **оба** события: `started` (первый старт) и `resumed` (снятие с паузы).
  - Событие `seeked` существует — использовать для подавления петель и фиксации ручной перемотки.
  - **Нет события буферизации/waiting!** Определять stall watchdog-таймером при отсутствии `timeupdate` в состоянии `playing`.
  - Обрабатывать `adStarted` / `adCompleted` (ставить партнёра в ожидание, не синхронизировать время во время рекламы).
  - Обрабатывать `autoplaySoundProhibited` (предлагать включение звука / кнопку play).
  - На случай тихого экрана ошибки без `inited` ставить таймаут инициализации (~12 с) с понятным сообщением на русском.

### Форматы URL для парсера

1. HTML-код `<iframe>` (приоритет 1: сохраняет `hash` и `hd`).
2. `video_ext.php` / `video_embed.php` на `vk.com`, `vk.ru`, `vkvideo.ru`, `vkvideo.com` (включая `m.`).
3. Ссылки с `?z=video{oid}_{id}` / `?z=clip{oid}_{id}` (`club...`, `wall...`, `video?z=...`).
4. Канонические страницы `/(playlist/[^/]+/)?(video|clip)(-?\d+)_(\d+)` на `vk.com`, `vk.ru`, `vkvideo.ru` (+ `m.`/`www.`).

---

## 5. Rutube Embed Player & postMessage API

**Официальные источники:**
- [Официальный FAQ Rutube: Встраивание (embed) видео](https://rutube.ru/info/embed/) (актуальный источник 2026 г.)
- [Архивный репозиторий rutube/RutubePlayerJSAPI](https://github.com/rutube/RutubePlayerJSAPI) (официально помечен: *«Данный репозиторий более не поддерживается!»*)

### Форматы URL и параметры

- Обычное видео и эфиры: `rutube.ru/video/{id}/` → `https://rutube.ru/play/embed/{id}`
- Shorts: `rutube.ru/shorts/{id}/` → эмбедятся **только** в горизонтальном плеере `https://rutube.ru/play/embed/{id}`
- Приватное видео («Только по ссылке»): `rutube.ru/video/private/{id}/?p={key}` → `https://rutube.ru/play/embed/{id}/?p={key}` (важен завершающий `/` перед `?p=`)
- Минимальный размер: `320 × 180 px`. Атрибут `iframe`: `allow="clipboard-write; autoplay"`.
- Актуальные query-параметры: `t` (старт в секундах; вместо старого `bmstart`), `stopTime`, `skinColor` (hex без `#`), `autoplay=true|false`, `autostartmute=true|false`, `q` (`144`..`2160` | `auto`), `getPlayOptions`.

### Исходящие `postMessage` команды

Отправляются **только JSON-строкой** `JSON.stringify({ type, data })` с targetOrigin `'https://rutube.ru'` **после** события `player:ready`:

| Команда `type` | `data` | Примечание |
| --- | --- | --- |
| `player:play` | `{}` | Старт воспроизведения |
| `player:pause` | `{}` | Пауза |
| `player:stop` | `{}` | Стоп со сбросом буфера видео и рекламы |
| `player:setCurrentTime` | `{ time: number }` | Абсолютная перемотка (сек) |
| `player:relativelySeek` | `{ time: number }` | Относительная перемотка (+/- сек) |
| `player:changeVideo` | `{ id, params?: { quality? } }` | Для приватных роликов безопаснее пересоздавать iframe с `/?p=` |
| `player:changeQuality` | `{ quality: '1080' }` | После `player:qualityList` |
| `player:mute` / `player:unMute` | — | Звук вкл/выкл |
| `player:setVolume` | `{ volume: 0..1 }` или `{ change: -1..1 }` | Громкость |
| `player:setSkinColor` | `{ color: 'RRGGBB' }` | Цвет скина |
| `player:showControls` / `player:hideControls` | — | Контролы |

Команда изменения скорости воспроизведения **не поддерживается** — коррекция дрейфа только через `player:setCurrentTime` (порог > 1,5 с). *(Внимание: в официальной справке есть опечатка `player:susupend` в примерах `suspend`/`wakeup` — эти небезопасные методы не использовать.)*

### Входящие `postMessage` события

**Обязательно** проверять `event.origin === 'https://rutube.ru'` и `event.source === iframe.contentWindow`, парсить `JSON.parse(event.data)`:

- `player:ready`: `{ clientId, videoId, playerId }`
- `player:init`: `{ clientId, videoId, playerId }`
- `player:playStart`: метаданные первого запуска
- `player:changeState`: `{ state: 'playing' | 'paused' | 'stopped', isLicensed, playerId }`
- `player:currentTime`: `{ time: number, playerId }` (пушится плеером)
- `player:durationChange`: `{ duration: number, playerId }`
- `player:buffering`: `{ range: Array<{ start: number, end: number }>, playerId }` — **передаёт забуференные интервалы, а не флаг сталла!**
- `player:adRequest` / `player:adStart` / `player:adEnd`: жизненный цикл рекламы (приостанавливать синк между `adStart` и `adEnd`)
- `player:rollState`: `{ type, state: 'play' | 'complete', playerId }` (резервный канал статуса рекламы)
- `player:volumeChange`: `{ volume: string | number, muted: boolean, playerId }` (приводить `Number(data.volume)` — в доках 2026 указан `<strNumeric>`)
- `player:changeFullscreen`: `{ isFullscreen: boolean, playerId }`
- `player:playComplete`: конец видео и рекламы
- `player:error`: `{ code: string, text: string, playerId }`
- `player:playOptionLoaded` / `player:playOptionsLoaded` (расхождение единственного/множественного числа в доках)
- **Нет события `autoplayBlocked`:** использовать fallback-таймер после `player:play`.

---

## 6. HTML5 `<video>`, `hls.js` и iOS Safari / PWA

**Официальные источники:**
- [video-dev/hls.js README & API](https://github.com/video-dev/hls.js/blob/master/docs/API.md)
- [MDN browser-compat-data: `Element.requestFullscreen`, `video`, `VisualViewport`, `dvh`](https://github.com/mdn/browser-compat-data)
- [MDN VisualViewport](https://developer.mozilla.org/en-US/docs/Web/API/VisualViewport)

### HTML5 + HLS (`hls.js@1.7.5`)

- Рекомендуемый порядок: сначала `Hls.isSupported()` (с `preferManagedMediaSource: true`), fallback — `video.canPlayType('application/vnd.apple.mpegurl')` для родного HLS (iPhone Safari без MSE).
- Загружать `hls.js` динамическим `import('hls.js')` по требованию, чтобы не раздувать начальный бандл (< 150 КБ gzip).
- Восстановление только при `data.fatal === true`:
  - `MEDIA_ERROR`: `hls.recoverMediaError()` с cooldown-защитой минимум 5 с. `swapAudioCodec()` **не использовать** (deprecated).
  - `NETWORK_ERROR`: внутренние ретраи уже исчерпаны, не зацикливать `hls.startLoad()` без backoff/действия пользователя.
- Обязательно вызывать `hls.destroy()` при размонтировании или смене видео.

### iOS Safari и мобильные особенности

- Всегда задавать атрибут `playsinline` на `<video>` (иначе iOS перехватывает плеер в нативный fullscreen без чата).
- **`Element.requestFullscreen()` и `Document.fullscreenEnabled` недоступны на iPhone** (только iPad). Обязательна проверка фичи + CSS-псевдополный экран (`position: fixed; inset: 0; width: 100vw; height: var(--vvh, 100dvh); z-index: 50`).
- **`100dvh` не учитывает экранную клавиатуру iOS:** подписываться на `window.visualViewport` (`resize` и `scroll`) и обновлять CSS-переменную `--vvh`, чтобы поле ввода чата не перекрывалось и не сдвигало плеер.
- **`document.visibilitychange`:** при возврате вкладки в `visible` заново синхронизировать часы (`ClockSync`), запрашивать снимок состояния комнаты и выравнивать позицию плеера.

---

## 7. Локальные ассеты чата: эмодзи и анимированные стикеры

### `emoji-picker-element` без CDN

**Источники:** [nolanlawson/emoji-picker-element](https://github.com/nolanlawson/emoji-picker-element), [emoji-picker-element-data](https://www.npmjs.com/package/emoji-picker-element-data)

- **Важная поправка пути:** `emoji-picker-element/i18n/ru` возвращает **404**. Правильный путь — **`emoji-picker-element/i18n/ru_RU`**.
- НЕ использовать устаревший `emoji-picker-element/svelte`. Подключать custom element `<emoji-picker>`.
- Локальные данные без запросов к jsDelivr: `emoji-picker-element-data/ru/cldr/data.json?url` (или `ru/emojibase/data.json?url`, оба присутствуют в `1.9.0`).
- Компонент жёстко требует работающий `IndexedDB` в браузере.

### Анимированные стикеры Google Noto Emoji

**Источники:** [Google Noto Animated Emoji Showcase](https://googlefonts.github.io/noto-emoji-animation/), [Каталог `data/api.json`](https://googlefonts.github.io/noto-emoji-animation/data/api.json), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)

- Исходный GitHub-репозиторий `googlefonts/noto-emoji-animation` приватный (404); официальные ассеты доступны через showcase и `fonts.gstatic.com/s/e/notoemoji/latest/<codepoint>/` (в каталоге 881 эмодзи).
- **Лицензия:** **CC BY 4.0**. Обязательно указать авторство *«Noto Animated Emoji by Google»* со ссылкой на источник и лицензию CC BY 4.0 в интерфейсе сайта и в `THIRD_PARTY_NOTICES.md` (а также отметить, если файлы изменялись).
- **Выбранный формат:** анимированный **`512.webp`** (~369 КБ на файл; работает нативно в `<img>` в Chrome/Firefox/Safari iOS 14+ без JS-рантайма; ленивая загрузка `loading="lazy"`). *(Сравнение: `512.avif` ~59 КБ, `lottie.json` ~37 КБ требует JS-рантайма, `512.gif` ~836 КБ.)*
- Скачать 30–40 отобранных эмодзи одноразовым скриптом в `apps/web/public/stickers/` со статическим манифестом.

---

## 8. Сводная матрица CSP и заголовков безопасности

Важно: CSP родительской страницы ограничивает ресурсы самой страницы и `src` у `<iframe>`; внутренние запросы кросс-доменного iframe регулируются CSP самого плеера.

**Обязательный заголовок ответа:** `Referrer-Policy: strict-origin-when-cross-origin` (критично против ошибки YouTube `153`).

| Директива | Разрешённые источники |
| --- | --- |
| `default-src` | `'self'` |
| `script-src` | `'self' https://www.youtube.com https://vkvideo.ru https://vk.com https://vk.ru` *(origin целиком, т.к. VK редиректит на `/dist/public/api/videoplayer.<hash>.js`, а YouTube подгружает `/s/player/.../www-widgetapi.js`)* |
| `frame-src` | `'self' https://www.youtube.com https://www.youtube-nocookie.com https://vkvideo.ru https://*.vkvideo.ru https://vk.com https://*.vk.com https://vk.ru https://*.vk.ru https://rutube.ru` *(для ручного режима `external` потребуется `https:` — настроить осознанно на этапе 5 или явно ограничить/задокументировать)* |
| `img-src` | `'self' data: blob:` *(плюс при показе превью: `https://i.ytimg.com https://*.userapi.com https://*.vkuserphoto.ru https://pic.rutube.ru`)* |
| `media-src` | `'self' https: blob:` *(прямые `.mp4`/`.webm`/`.m3u8` и MSE)* |
| `connect-src` | `'self' ws: wss: https:` *(Socket.IO + загрузка HLS-сегментов с произвольных HTTPS-хостов)* |
| `font-src` | `'self'` *(локальные шрифты с кириллицей)* |
| `style-src` | `'self' 'unsafe-inline'` *(для динамических стилей плееров / CSS custom properties)* |

---

## 9. Пробелы и пункты для эмпирической проверки на этапах 1–2

1. **VK Видео (проверено на этапе 2, 2026-12-29):**
   - `https://vkvideo.ru/js/api/videoplayer.js` отдаёт `302` → `https://vkvideo.ru/dist/public/api/videoplayer.a5e5c23933f9efef441d8151dee15492.js` (`window.VK.VideoPlayer === 'function'`, размер ~4 КБ; `curl -I` возвращает `418`, Chromium GET возвращает `200`). При вызове `VK.VideoPlayer(iframe)` скрипт однократно шлёт `postMessage({ method: 'init' }, '*')`.
   - YouTube-ре-эмбеды внутри `video_ext.php` (например, `video-31358223_171874712`, внутри него вложен `youtube.com/embed/...`) не шлют `inited`.
   - Три нативных ролика с главной `vkvideo.ru` (`-210979066_456245106`, `-110135406_456244471`, `-50883936_456247331`) при прямом открытии `video_ext.php` загружают `<vk-video-player>` в Shadow DOM (включая сегмент 240p), однако при cross-origin встраивании на `http://127.0.0.1` **без `hash`** (и на `vkvideo.ru`, и на `vk.com`) внутри iframe отображается экран `Код ошибки: video.getEmbed: api_error 15 Access denied` без `postMessage`-событий.
   - Две публичные ссылки `vk.com/video_ext.php` с устаревшими `hash` (`-31038184_456242753`, `-62681029_456239102`) вернули «Видео недоступно» и `video.getEmbed: api_error 15 Access denied` без `inited`. Запросы к `stats.vk-portal.net` возвращали `403`.
   - Адаптер корректно завершает ожидание через `VK_INIT_TIMEOUT` (12 с) с подсказкой вставить код `<iframe>` из «Поделиться → Экспортировать». Проверка живого `inited`/`timeupdate`/`volume`/`clip` остаётся для реальной пользовательской ссылки с действующим `hash` и разрешённым встраиванием.

2. **Rutube (проверено на этапе 2, 2026-12-29):**
   - Живой ролик `9689fadbded19162858c13628cf220b8` загрузил `player:ready` (~1.3–1.5 с), корректно отработал `play`, `pause` и `seek` (+10 с) **в состоянии паузы**: плеер остался на паузе (`postSeekStates: ["seeking", "seeked"]`, без ложного перехода в `playing`).
   - Фактические расхождения с документацией, учтённые в `rutubeAdapter.ts`:
     - `player:playOptionsLoaded` приходит во множественном числе.
     - `player:currentTime` содержит `{ videoId, time, currentTime, duration, playerId }`.
     - `player:changeState` присылает **`"pause"`** (без `d` на конце), а также недокументированные состояния **`"seeking"`**, **`"seeked"`** и **`"buffering"`**.
     - `player:error` для заблокированного видео `7716bd3e665725c3c008ae7ab4ff02e2` пришёл в формате `{ fatal: true, type: "blocked_by_copyright", message: "This video was hidden because of copyright reasons (please check your VPN connection).", playerId: "video_frame" }` (а не `{ code, text }`), вместе с `player:playOptionsLoaded` (`detail.type: "blocking_rule"`). Адаптер переводит `blocked_by_copyright` в понятное русское сообщение и не показывает ложный оверлей автозапуска.
   - Также замечены посторонние сообщения Яндекс.Метрики (`__yminfo`) с origin `rutube.ru` — они безопасно игнорируются.

3. **YouTube и `Referrer-Policy` (проверено на этапе 2, 2026-12-29):**
   - Без HTTP-origin / Referer воспроизводится ошибка `153`. С заголовком `Referrer-Policy: strict-origin-when-cross-origin` и атрибутом `referrerpolicy` на `<iframe>` ошибка `153` исчезает: `fhG5ToCpNh4`, `YE7VzlLtp-4`, `aqz-KE-bpKQ` на `http://127.0.0.1` проходят `onReady` (~1.1 с).
   - На этой VM (Германия, датацентровый IP, `127.0.0.1`) все три ролика возвращают `onError: 150` (`fhG5ToCpNh4` сразу после `onReady`, `YE7VzlLtp-4` и `aqz-KE-bpKQ` при попытке старта `play()` после `onStateChange: -1 -> 3`). Адаптер показывает `Автор запретил встраивание этого видео YouTube.` и не перекрывает ошибку оверлеем `autoplayBlocked`.
   - Эвристику рекламы YouTube и реальное воспроизведение встраиваемых роликов нужно дополнительно проверить в обычном браузере пользователя (вне датацентрового IP).

4. **Клавиатура iOS Safari (`--vvh`) и анимированный WebP:** Проверить фактическое поведение `--vvh` и отсутствие сдвига плеера на этапе 4 (при наличии реального устройства или симулятора; в Playwright эмулировать мобильные вьюпорты портрет и ландшафт).
5. **Выбор `ru/cldr/data.json` vs `ru/emojibase/data.json`:** Оба файла присутствуют в `emoji-picker-element-data@1.9.0`; на этапе 3 проверить качество поиска по русским ключевым словам.
