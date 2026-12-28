<script lang="ts">
  import { Play, Clock, AlertTriangle } from '@lucide/svelte';
  import type { Participant } from '@watch-together/shared';
  import type { PlayerError } from '../lib/players/types';

  type Props = {
    videoEl: HTMLVideoElement | null;
    hasSource: boolean;
    joinedPlayback: boolean;
    autoplayBlocked: boolean;
    waitingParticipants: Participant[];
    error: PlayerError | null;
    onJoinPlayback: () => void;
    onRetryPlay: () => void;
    onContinueWithoutWaiting: () => void;
  };

  let {
    videoEl = $bindable(),
    hasSource,
    joinedPlayback,
    autoplayBlocked,
    waitingParticipants,
    error,
    onJoinPlayback,
    onRetryPlay,
    onContinueWithoutWaiting,
  }: Props = $props();

  function formatWaitingReason(p: Participant): string {
    if (p.waitingReasons.ad) return 'реклама';
    if (p.waitingReasons.buffering) return 'буферизация';
    if (p.waitingReasons.manual) return 'просит подождать';
    return 'не готов';
  }
</script>

<div class="relative aspect-video w-full overflow-hidden rounded-2xl border border-border bg-black">
  <!-- svelte-ignore a11y_media_has_caption -->
  <video
    bind:this={videoEl}
    playsinline
    controls={joinedPlayback && hasSource}
    data-testid="video-element"
    class="h-full w-full bg-black object-contain"
  ></video>

  {#if !hasSource}
    <div class="absolute inset-0 flex flex-col items-center justify-center bg-surface/95 p-6 text-center">
      <p class="text-base font-medium text-ink">Видео ещё не выбрано</p>
      <p class="mt-1 text-sm text-muted">
        Вставьте ссылку на .mp4, .webm или .m3u8 выше либо нажмите «Тестовое видео».
      </p>
    </div>
  {:else if !joinedPlayback}
    <div class="absolute inset-0 flex flex-col items-center justify-center bg-black/75 p-6 text-center">
      <button
        type="button"
        onclick={onJoinPlayback}
        data-testid="join-playback-btn"
        class="flex min-h-14 items-center gap-3 rounded-2xl bg-accent px-7 text-base font-semibold text-bg transition-colors hover:bg-accent-hover"
      >
        <Play size={22} />
        Присоединиться к просмотру
      </button>
      <p class="mt-3 max-w-sm text-sm text-muted">
        Нажмите один раз, чтобы браузер разрешил синхронный запуск видео со звуком.
      </p>
    </div>
  {:else if autoplayBlocked}
    <div class="absolute inset-0 flex flex-col items-center justify-center bg-black/75 p-6 text-center">
      <button
        type="button"
        onclick={onRetryPlay}
        data-testid="retry-play-btn"
        class="flex min-h-14 items-center gap-3 rounded-2xl bg-accent px-7 text-base font-semibold text-bg transition-colors hover:bg-accent-hover"
      >
        <Play size={22} />
        Воспроизвести
      </button>
      <p class="mt-3 max-w-sm text-sm text-muted">
        Браузер заблокировал автозапуск. Нажмите кнопку, чтобы синхронизироваться.
      </p>
    </div>
  {/if}

  {#if waitingParticipants.length > 0 && hasSource}
    <div
      data-testid="waiting-banner"
      class="absolute inset-x-3 top-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-accent/50 bg-bg/92 px-4 py-3 text-sm"
    >
      <div class="flex items-center gap-2 text-ink">
        <Clock size={16} class="shrink-0 text-accent" />
        <span>
          <strong>Ждём партнёра:</strong>
          {waitingParticipants.map((p) => `${p.avatar} ${p.name} (${formatWaitingReason(p)})`).join(', ')}
        </span>
      </div>
      <button
        type="button"
        onclick={onContinueWithoutWaiting}
        data-testid="continue-without-waiting-btn"
        class="min-h-11 rounded-lg border border-border bg-surface-2 px-3 text-sm font-medium text-ink transition-colors hover:border-accent"
      >
        Продолжить без ожидания
      </button>
    </div>
  {/if}

  {#if error}
    <div
      role="alert"
      data-testid="player-error"
      class="absolute inset-x-3 bottom-3 flex items-center gap-2 rounded-xl border border-danger/60 bg-bg/95 px-4 py-3 text-sm text-danger"
    >
      <AlertTriangle size={16} class="shrink-0" />
      <span>{error.message}</span>
    </div>
  {/if}
</div>
