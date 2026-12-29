# Watch Together

Приложение для синхронного просмотра видео вдвоём (ПК и телефон). Поддерживает прямые `.mp4`/`.webm`, HLS (`.m3u8`), YouTube, VK Видео и Rutube.

## 1. Деплой на сервер (Docker + HTTPS)

> Скрипт проверки портов работает **только в режиме чтения** — он ничего не останавливает, не удаляет и не меняет на сервере.

### Шаг 1. Проверьте занятые порты

Сначала убедитесь, какие порты уже заняты другими сервисами:

```bash
chmod +x scripts/check-ports.sh
./scripts/check-ports.sh
```

По умолчанию проверяются порты `80`, `443` (TCP и UDP) и `3000` (или `APP_PORT`). Можно передать свои порты:

```bash
./scripts/check-ports.sh 80 443 3010
```

- Код выхода `0` — все проверенные порты свободны.
- Код выхода `2` — часть портов занята (не останавливайте чужие сервисы, выберите Вариант Б ниже).

### Шаг 2. Настройте `.env` и DNS

1. Создайте DNS A-запись для вашего домена (например, `watch.example.com`), указывающую на IP сервера.
2. Скопируйте файл переменных окружения и задайте домен (и при необходимости свободный `APP_PORT`):

```bash
cp .env.example .env
nano .env
```

Пример `.env`:

```env
DOMAIN=watch.example.com
APP_PORT=3000
CORS_ORIGIN=
MAX_PARTICIPANTS_DEFAULT=2
```

### Шаг 3. Запустите подходящий вариант

#### Вариант А — порты `80` и `443` свободны (автоматический HTTPS через Caddy)

```bash
docker compose --profile https up -d --build
```

Caddy автоматически получит и будет продлевать TLS-сертификат Let's Encrypt, проксирует HTTP и WebSocket (`/socket.io/`), а также добавит заголовок `Referrer-Policy: strict-origin-when-cross-origin`.

#### Вариант Б — порты `80` или `443` уже заняты другим веб-сервером

**Не запускайте `--profile https`**, чтобы не конфликтовать с существующими сервисами. Запустите только контейнер приложения на свободном локальном порту `127.0.0.1:${APP_PORT}`:

```bash
docker compose up -d --build
```

Если порт `3000` тоже занят, укажите другой в `.env` (например, `APP_PORT=3010`), перепроверьте `./scripts/check-ports.sh 80 443 3010` и повторите запуск.

Затем добавьте проксирование в ваш существующий веб-сервер (подставьте свой домен и порт):

**Пример для Nginx:**

```nginx
server {
    listen 443 ssl http2;
    server_name watch.example.com;

    # ssl_certificate и ssl_certificate_key — как в остальных ваших сайтах

    add_header Referrer-Policy "strict-origin-when-cross-origin" always;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_read_timeout 86400;
    }
}
```

После редактирования проверьте и перезагрузите Nginx:

```bash
sudo nginx -t && sudo systemctl reload nginx
```

**Пример для существующего Caddy:**

```caddyfile
watch.example.com {
    encode zstd gzip
    header Referrer-Policy "strict-origin-when-cross-origin"
    reverse_proxy 127.0.0.1:3000
}
```

### Шаг 4. Проверка, логи, обновление и бэкап SQLite

```bash
# Проверка здоровья приложения (локально на сервере)
curl -fsS http://127.0.0.1:3000/api/health

# Статус контейнеров и логи
docker compose --profile https ps
docker compose --profile https logs -f --tail=100

# Обновление до новой версии
git pull
docker compose --profile https up -d --build

# Остановка (для Варианта Б уберите --profile https)
docker compose --profile https down

# Бэкап базы SQLite из Docker volume (безопасно через .backup или копию при остановленном app)
mkdir -p backups
docker compose exec -T app node -e "
  const Database = require('better-sqlite3');
  const db = new Database('/data/watch-together.sqlite', { readonly: true });
  db.backup('/tmp/wt-backup.sqlite').then(() => { db.close(); });
" && docker compose cp app:/tmp/wt-backup.sqlite ./backups/watch-together-$(date +%F).sqlite \
  && docker compose exec -T app rm -f /tmp/wt-backup.sqlite
```

(В Варианте Б просто опустите флаг `--profile https` во всех командах выше.)

---

## 2. Локальная разработка

Требуется **Node.js >= 26** и **pnpm**.

```bash
pnpm install
pnpm dev
```

Команды проверки:

```bash
pnpm typecheck
pnpm test
pnpm build
pnpm exec playwright test
```

Для сбора диагностических логов синхронизации откройте комнату с параметром `?debug=1` (например, `https://watch.example.com/r/<код>?debug=1`).

---

## 3. Особенности встроенных плееров

- **VK Видео:** для корректного встраивания на ПК и iPhone требуется **доменное имя** (например, HTTPS-домен или `localhost`). При открытии по голому IP-адресу (`http://192.168.x.x:5173`) VK отклоняет запрос с ошибкой доступа (`error_code: 15`). Если ролик приватный, вставляйте полный код `<iframe>` из меню «Поделиться → Экспортировать» (с параметром `hash`).
- **Rutube:** расширения блокировки рекламы (AdBlock, uBlock Origin и др.) могут блокировать управление плеером через `postMessage` — видео играет, но не ставится на паузу и не перематывается по команде партнёра. В этом случае приложение покажет подсказку: отключите блокировщик для сайта приложения и для `rutube.ru` (или откройте комнату в режиме инкогнито).

## 4. Чат комнаты

Текст отправляется клавишей Enter или кнопкой со стрелкой. Shift+Enter добавляет строку.
«Отправлено» означает, что сервер сохранил сообщение. «Доставлено» появляется, когда
клиент другого участника получил сообщение в чате или при загрузке истории.
Это не подтверждение прочтения. История открывается по 50 сообщений.
Уведомления о наборе текста и реакции поверх видео в историю не записываются.

Свои стикеры доступны всей комнате. Выбор файла добавляет его в набор и сразу
отправляет в чат. Принимаются PNG и WebP размером до 512 КБ. Сервер проверяет
содержимое и декодирует изображение с ограничением на общее число пикселей.
История и загруженные файлы входят в резервную копию SQLite. Автоматического удаления нет.

Русская панель эмодзи и 36 стикеров [Noto Animated Emoji by Google](https://googlefonts.github.io/noto-emoji-animation/)
загружаются с этого же сайта. Лицензия [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
Сведения об авторах и исходных файлах приведены в [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## 5. Просмотр на телефоне и установка приложения

Кнопка «На весь экран» рядом с чатом разворачивает всю комнату с плеером.
Если браузер не поддерживает полноэкранный режим, приложение занимает видимую
часть окна. Во время просмотра поверните телефон горизонтально и нажмите
значок чата, чтобы открыть его поверх видео. В вертикальном режиме чат
находится под плеером. Для возврата скрытой панели коснитесь экрана или
подвигайте мышью.

Для установки откройте готовую сборку по HTTPS. На iPhone в Safari нажмите
«Поделиться» → «На экран Домой». На Android в Chrome нажмите «Установить»
на главной или выберите установку в меню браузера.

После первой успешной загрузки главная страница доступна без сети.
Комнаты и чат требуют подключения. Service worker не кэширует запросы
к `/api/` и `/socket.io/`, видео и сообщения. После обновления сервера
закройте все вкладки приложения и откройте его заново, чтобы применить новую версию.
