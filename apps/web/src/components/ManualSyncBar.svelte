<script lang="ts">
  import { onMount } from 'svelte';
  import { Pause, Play, RotateCcw, Timer } from '@lucide/svelte';
  import { manualTime, type ManualAction, type RoomState } from '@watch-together/shared';

  let { room, serverNow, disabled, send }: {
    room: RoomState;
    serverNow: () => number;
    disabled: boolean;
    send: (action: ManualAction) => void;
  } = $props();

  let now = $state(0);
  onMount(() => {
    const update = () => { now = serverNow(); };
    update();
    const id = setInterval(update, 100);
    document.addEventListener('visibilitychange', update);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', update);
    };
  });

  // Derive from the server anchor on every paint, even after a background tab wakes up.
  const time = $derived(manualTime(room, now));
  const pad = (n: number) => String(Math.floor(n)).padStart(2, '0');
  const label = $derived(!room.manualAction ? '' : !room.playing ? 'Пауза'
    : time.countdown || (room.manualAction === 'start' && time.elapsed < 2 ? 'Старт!'
    : room.manualAction === 'resume' && now - room.anchorServerMs < 2000 ? 'Продолжаем' : 'Смотрим'));
</script>

<div class="manual">
  <div class="timer">
    <Timer size={18} />
    <span data-testid="manual-time" aria-label="Общий таймер">
      {time.elapsed >= 3600 ? pad(time.elapsed / 3600) + ':' : ''}{pad(time.elapsed / 60 % 60)}:{pad(time.elapsed % 60)}
    </span>
  </div>
  <span data-testid="manual-signal" role="status" class={{ counting: time.countdown > 0 }}>{label}</span>
  <div class="actions">
    {#if !room.manualAction}
      <button class="action" {disabled} data-testid="manual-start" onclick={() => send('start')}>
        <Play size={16}/> Отсчёт 3–2–1
      </button>
    {:else}
      <button class="tool" {disabled} data-testid="manual-start" aria-label="Новый отсчёт с нуля"
        title="Новый отсчёт с нуля" onclick={() => send('start')}><RotateCcw size={17}/></button>
      {#if room.playing}
        <button class="quiet" {disabled} data-testid="manual-pause" onclick={() => send('pause')}>
          <Pause size={16}/> Пауза
        </button>
      {:else}
        <button class="action" {disabled} data-testid="manual-resume" onclick={() => send('resume')}>
          <Play size={16}/> Продолжаем
        </button>
      {/if}
    {/if}
  </div>
</div>

<style>
  .manual, .timer, .actions { display: flex; align-items: center; gap: .5rem; }
  .manual { flex: 1; min-width: 0; gap: 1rem; }
  .timer { font-weight: 650; }
  [role=status] { font-size: .875rem; font-weight: 600; color: var(--color-accent); }
  [role=status].counting { font-size: 1rem; }
  .actions { margin-left: auto; gap: 0; }
  @media (max-width: 1120px) {
    .manual { gap: .5rem; flex-wrap: wrap; }
    .actions button { padding-inline: .6rem; }
  }
  @media (max-width: 660px) {
    .manual { display: grid; grid-template-columns: auto 1fr; gap: 0 .5rem; }
    .timer { font-size: .875rem; }
    [role=status] { font-size: .8125rem; }
    .actions { grid-column: 1 / -1; margin: 0; }
    .actions :last-child { flex: 1; }
  }
</style>
