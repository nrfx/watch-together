<script lang="ts">
  import { onMount } from 'svelte';
  import { notoStickers } from '@watch-together/shared';

  let { id, token, small = false }: { id: string; token: string; small?: boolean } = $props();
  let image: HTMLImageElement;
  let visible = $state(false);
  let src = $state<string>();

  onMount(() => {
    // Native lazy loading may fetch an entire grid of animated WebP files on open.
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      visible = true;
      observer.disconnect();
    });
    observer.observe(image);
    return () => observer.disconnect();
  });

  $effect(() => {
    if (!visible) return;
    if (Object.hasOwn(notoStickers, id)) {
      src = '/stickers/' + id + '.webp';
      return;
    }
    if (!token) return;
    const controller = new AbortController();
    let url: string | undefined;
    void fetch('/api/stickers/' + id, {
      headers: { Authorization: 'Bearer ' + token },
      signal: controller.signal,
    }).then(async response => {
      if (!response.ok) return;
      const blob = await response.blob();
      if (controller.signal.aborted) return;
      url = URL.createObjectURL(blob);
      src = url;
    }).catch(() => { /* Keep the alternative text while disconnected. */ });
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  });
</script>

<img bind:this={image} {src} alt={notoStickers[id] ?? 'Свой стикер'} loading="lazy"
  class={small ? 'aspect-square w-full object-contain' : 'block size-28 object-contain'} />
