# Сторонние материалы чата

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
