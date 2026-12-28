<script lang="ts">
  import { onMount } from 'svelte';
  import Home from './routes/Home.svelte';
  import Room from './routes/Room.svelte';
  import { isDebugModeEnabled } from './lib/diagnostics/syncDiagnostics';

  function extractRoomId(pathname: string): string | null {
    const match = /^\/r\/([A-Za-z0-9_-]+)\/?$/.exec(pathname);
    return match ? (match[1] ?? null) : null;
  }

  let currentPath = $state(window.location.pathname);
  let roomId = $derived(extractRoomId(currentPath));

  function navigate(path: string): void {
    const target = isDebugModeEnabled(window.location.search)
      ? `${path}?debug=1`
      : path;
    if (window.location.pathname + window.location.search === target) return;
    window.history.pushState({}, '', target);
    currentPath = path;
  }

  onMount(() => {
    const onPopState = () => {
      currentPath = window.location.pathname;
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  });
</script>

{#if roomId}
  <Room {roomId} onNavigateHome={() => navigate('/')} />
{:else}
  <Home onEnterRoom={(id) => navigate(`/r/${id}`)} />
{/if}
