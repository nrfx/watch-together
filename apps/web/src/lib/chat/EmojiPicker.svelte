<script lang="ts">
  import { onMount } from 'svelte';
  let { select }: { select: (unicode: string) => void } = $props();
  let container: HTMLDivElement;
  let failed = $state(false);
  onMount(() => {
    let disposed = false;
    async function init() {
      const [{ Picker }, { default: i18n }, { default: dataSource }] = await Promise.all([
        import('emoji-picker-element'),
        import('emoji-picker-element/i18n/ru_RU.js'),
        import('emoji-picker-element-data/ru/cldr/data.json?url'),
      ]);
      if (disposed) return;
      const picker = new Picker({ locale: 'ru', i18n, dataSource });
      picker.classList.add('dark');
      picker.addEventListener('emoji-click', event => {
        if (event.detail.unicode) select(event.detail.unicode);
      });
      container.replaceChildren(picker);
    }
    void init().catch(() => { failed = true; });
    return () => { disposed = true; };
  });
</script>

<div bind:this={container} class="picker">
  {failed ? 'Не удалось открыть эмодзи' : 'Загружаем эмодзи…'}
</div>

<style>
  .picker { font-size: .875rem; color: var(--color-muted); }
  .picker :global(emoji-picker) {
    width: 100%;
    height: min(335px, 42dvh);
    --background: var(--color-surface);
    --border-size: 0;
    --input-border-color: var(--color-border);
    --input-font-size: 16px;
    --indicator-color: var(--color-accent);
    --num-columns: 7;
  }
</style>
