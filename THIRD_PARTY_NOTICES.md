# Сторонние материалы

## Noto Animated Emoji by Google

В каталоге `apps/web/public/stickers/` находятся 36 анимированных стикеров из
[коллекции Google Noto Animated Emoji](https://googlefonts.github.io/noto-emoji-animation/).
Автор — Google. Лицензия [Creative Commons Attribution 4.0 International (CC BY 4.0)](https://creativecommons.org/licenses/by/4.0/).

Файлы WebP размером 512 × 512 сохранены без изменений. Имена файлов соответствуют
кодовым точкам из [каталога](https://googlefonts.github.io/noto-emoji-animation/data/api.json).
Список и русские подписи находятся в `packages/shared/src/stickers.json`.
Для обновления локальных копий вручную можно выполнить `node scripts/fetch-noto-stickers.mjs`.
При сборке и запуске сайта скачивание не требуется.

## Панель эмодзи

- [emoji-picker-element](https://github.com/nolanlawson/emoji-picker-element) — Nolan Lawson и участники проекта.
- [emoji-picker-element-data](https://github.com/nolanlawson/emoji-picker-element-data) — русские данные CLDR.

Оба пакета распространяются по [лицензии Apache 2.0](apps/web/public/licenses/emoji-picker-element.txt).

## Шрифт и значки

- [Golos Text](https://github.com/googlefonts/golos-text), The Golos Text Project Authors. Локальные файлы из `@fontsource-variable/golos-text` распространяются по [SIL Open Font License 1.1](apps/web/public/licenses/golos-text.txt).
- [Lora](https://github.com/cyrealtype/Lora-Cyrillic), The Lora Project Authors. Локальные файлы из `@fontsource-variable/lora` распространяются по [SIL Open Font License 1.1](apps/web/public/licenses/lora.txt).
- [Lucide](https://lucide.dev/), Lucide Icons and Contributors. Значки интерфейса и адаптированная для логотипа иконка MoonStar используются по [лицензиям Lucide и Feather](apps/web/public/licenses/lucide.txt).
