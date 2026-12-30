<script lang="ts">
  import { MoonStar } from '@lucide/svelte';
</script>

<span class="brand">
  <MoonStar size={34} strokeWidth={1.3} fill="currentColor" class="text-accent"/>
  <span>Смотрим вместе</span>
</span>

<style>
  .brand { display: inline-flex; gap: .7rem; align-items: center; white-space: nowrap;
    font-size: 1.5rem; letter-spacing: -.045em; font-weight: 700; }
  @media (max-width: 660px) {
    .brand { font-size: 1.18rem; gap: .5rem; }
    .brand :global(svg) { width: 30px; height: 30px; }
  }
</style>
