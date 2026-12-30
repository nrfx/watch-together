<script lang="ts">
  import { Play, Clock, AlertTriangle, ExternalLink, ShieldAlert, X, Clapperboard, Sparkle } from '@lucide/svelte';
  import type { Participant, VideoSourceKind } from '@watch-together/shared';
  import type { PlayerError } from '../lib/players/types';

  import { externalPage } from '../lib/players/externalAdapter';
  import ReactionOverlay from '../lib/chat/ReactionOverlay.svelte';
  import type { RoomSocket } from '../lib/socket/roomSocket';

  type Props = {
    socket: RoomSocket | null;
    videoEl: HTMLVideoElement | null;
    embedEl: HTMLDivElement | null;
    sourceKind: VideoSourceKind | null;
    sourceUrl: string | null;
    hasSource: boolean;
    joinedPlayback: boolean;
    autoplayBlocked: boolean;
    playerUnresponsive?: boolean;
    waitingParticipants: Participant[];
    error: PlayerError | null;
    onJoinPlayback: () => void;
    onRetryPlay: () => void;
    onContinueWithoutWaiting: () => void;
    onDismissUnresponsiveHint?: () => void;
  };

  let {
    socket,
    videoEl = $bindable(),
    embedEl = $bindable(),
    sourceKind,
    sourceUrl,
    hasSource,
    joinedPlayback,
    autoplayBlocked,
    playerUnresponsive = false,
    waitingParticipants,
    error,
    onJoinPlayback,
    onRetryPlay,
    onContinueWithoutWaiting,
    onDismissUnresponsiveHint,
  }: Props = $props();

  let isEmbed = $derived(
    sourceKind === 'youtube' || sourceKind === 'vk' || sourceKind === 'rutube',
  );
  let isExternal = $derived(sourceKind === 'external');
  const page = $derived(isExternal ? externalPage(sourceUrl, window.location.origin) : null);

  function formatWaitingReason(p: Participant): string {
    if (p.waitingReasons.ad) return 'реклама';
    if (p.waitingReasons.buffering) return 'буферизация';
    if (p.waitingReasons.manual) return 'просит подождать';
    return 'не готов';
  }
</script>

{#if isExternal}
  <div class="external-notice" data-testid="external-notice">
    <div class="min-w-0">
      <strong>Ручной режим · без автосинхронизации</strong>
      <p>Включайте видео сами по сигналу. Если сайт не открылся, используйте ссылку.</p>
    </div>
    {#if page}
      <a href={page.href} target="_blank" rel="noopener noreferrer" class="tool"
        aria-label="Открыть в новой вкладке" title={'Открыть в новой вкладке · ' + page.host}>
        <span class="min-w-0">
          <span class="block">Открыть в новой вкладке</span>
          <span class="block truncate text-xs text-muted">{page.host}</span>
        </span>
        <ExternalLink class="shrink-0" size={18}/>
      </a>
    {/if}
  </div>
{/if}
<div class="stage flex flex-col gap-3 md:flex-row md:items-start">
  <div class="picture relative aspect-video w-full min-w-0 overflow-hidden md:flex-1 rounded-2xl border border-border bg-black">
    <ReactionOverlay {socket} />
    <!-- svelte-ignore a11y_media_has_caption -->
    <video
      bind:this={videoEl}
      playsinline
      controlslist="nofullscreen"
      controls={joinedPlayback && hasSource && !isEmbed && !isExternal}
      data-testid="video-element"
      class="h-full w-full bg-black object-contain {isEmbed || isExternal ? 'hidden' : ''}"
    ></video>

    <div
      bind:this={embedEl}
      data-testid="embed-container"
      class="embed h-full w-full bg-black {isEmbed ? '' : 'hidden'}"
    ></div>

    {#if !hasSource}
      <div class="empty">
        <div class="slate">
          <Clapperboard size={56} strokeWidth={1.6} />
          <span class="star"><Sparkle size={18} fill="currentColor"/></span>
          <span class="star tiny"><Sparkle size={12} fill="currentColor"/></span>
        </div>
        <h1>Что смотрим?</h1>
        <p>Вставьте ссылку на YouTube, VK Видео, Rutube MP4, WebM или HLS. Для других сайтов доступен ручной режим.</p>
      </div>
    {:else if isExternal}
      {#if page?.canEmbed}
        <iframe src={page.href} title={'Внешний сайт ' + page.host}
          data-testid="manual-frame" class="h-full w-full border-0"
          sandbox="allow-scripts allow-same-origin allow-presentation"
          referrerpolicy="no-referrer"></iframe>
      {:else}
        <div class="empty text-sm text-muted">Эту страницу можно открыть только в новой вкладке.</div>
      {/if}
    {:else if !joinedPlayback}
      <div class="join absolute inset-0 flex flex-col items-center justify-center bg-black/75 p-4 text-center">
        <button
          type="button"
          onclick={onJoinPlayback}
          data-testid="join-playback-btn"
          class="action"
        >
          <Play size={22} />
          Присоединиться к просмотру
        </button>
        <p class="mt-3 max-w-sm text-sm text-muted">
          Нажмите один раз, чтобы браузер разрешил синхронный запуск видео со звуком.
        </p>
      </div>
    {:else if autoplayBlocked && !isEmbed}
      <div class="join absolute inset-0 flex flex-col items-center justify-center bg-black/75 p-4 text-center">
        <button
          type="button"
          onclick={onRetryPlay}
          data-testid="retry-play-btn"
          class="action"
        >
          <Play size={22} />
          Воспроизвести
        </button>
        <p class="mt-3 max-w-sm text-sm text-muted">
          Браузер заблокировал автозапуск. Нажмите кнопку, чтобы синхронизироваться.
        </p>
      </div>
    {/if}

    {#if waitingParticipants.length > 0 && hasSource && !isExternal}
      <div
        data-testid="waiting-banner"
        class="waiting absolute inset-x-3 top-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-accent/50 bg-bg/92 px-4 py-3 text-sm"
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
          class="min-h-11 rounded-lg border border-border bg-surface-2 px-3 text-sm font-medium text-ink hover:border-accent"
        >
          Продолжить без ожидания
        </button>
      </div>
    {/if}

    {#if error && !isExternal}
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

  {#if hasSource && !isExternal && joinedPlayback && autoplayBlocked && isEmbed}
    <aside
      data-testid="embed-autoplay-hint"
      class="player-note side flex w-full flex-col gap-3 rounded-2xl border border-accent/50 bg-surface p-4 text-sm text-ink md:w-72 md:shrink-0"
    >
      <div class="flex items-center gap-2 font-medium text-accent">
        <Play size={16} class="shrink-0" />
        <span>Нажмите Play внутри плеера</span>
      </div>
      <p class="text-xs leading-relaxed text-muted">
        Браузер не разрешил автозапуск. После нажатия позиция синхронизируется.
      </p>
      <p class="text-xs leading-relaxed text-muted">
        Если после нажатия Play синхронизация не срабатывает, попробуйте отключить блокировщик рекламы.
      </p>
      <button
        type="button"
        onclick={onRetryPlay}
        data-testid="retry-play-btn"
        class="flex min-h-11 items-center justify-center gap-2 rounded-xl bg-accent px-4 text-sm font-medium text-bg hover:bg-accent-hover"
      >
        <Play size={16} />
        Повторить запуск
      </button>
    </aside>
  {/if}
</div>

{#if hasSource && !isExternal && playerUnresponsive}
  <div
    role="status"
    data-testid="adblock-hint"
    class="player-note flex items-start justify-between gap-3 rounded-2xl border border-accent/60 bg-surface px-4 py-3 text-sm text-ink"
  >
    <div class="flex items-start gap-2.5">
      <ShieldAlert size={18} class="mt-0.5 shrink-0 text-accent" />
      <div class="space-y-1">
        <p class="font-medium text-accent">Плеер не реагирует на команды синхронизации</p>
        <p class="text-xs leading-relaxed text-muted">
          Обычно это вызывает блокировщик рекламы (AdBlock, uBlock Origin и др.) или расширения браузера. Попробуйте отключить блокировщик для этого сайта и для сайта плеера (например, rutube.ru) или открыть комнату в режиме инкогнито.
        </p>
      </div>
    </div>
    {#if onDismissUnresponsiveHint}
      <button
        type="button"
        onclick={onDismissUnresponsiveHint}
        aria-label="Скрыть подсказку"
        data-testid="dismiss-adblock-hint-btn"
        class="flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-lg border border-border bg-surface-2 text-muted hover:border-accent hover:text-ink"
      >
        <X size={16} />
      </button>
    {/if}
  </div>
{/if}

<style>
  .external-notice { display: flex; align-items: center; justify-content: space-between;
    gap: 8px; font-size: .875rem; padding-inline: 4px; }
  .external-notice p { font-size: .8125rem; color: var(--color-muted); }
  .external-notice a { width: min(230px, 42%); flex-shrink: 0; text-align: left; color: var(--color-accent); }
  @media (max-width: 660px) {
    .external-notice { flex-wrap: wrap; gap: 0; font-size: .8125rem; }
    .external-notice a { width: 100%; padding: 0; justify-content: start; }
  }
  /* Keep the side bars outside YouTube. Size against the actual picture area,
     which changes with the Safari toolbars, safe areas and player notices. */
  :global([data-overlay=true][data-source=youtube]) .picture { container-type: size; }
  :global([data-overlay=true][data-source=youtube]) .embed {
    position: absolute;
    inset: 0;
    margin: auto;
    width: min(100%, 100cqh * 16 / 9);
    height: min(100%, 100cqw * 9 / 16);
  }

  .empty {
    display: flex; position: absolute; inset: 0; flex-direction: column;
    justify-content: center; align-items: center; background: #141316;
    padding: 1rem; text-align: center;
  }
  .slate { position: relative; color: var(--color-accent); transform: rotate(-10deg); margin-bottom: 1.5rem; }
  .star { position: absolute; right: -24px; top: 0; }
  .tiny { left: -21px; right: auto; top: 50%; }
  .empty h1 { font-size: clamp(1.35rem, 2.4vw, 2rem); font-weight: 660; letter-spacing: -.045em; }
  .empty p { margin-top: .5rem; font-size: .875rem; line-height: 1.55; max-width: 22rem; color: var(--color-muted); }
  .join .action { white-space: normal; font-size: 1rem; min-height: 52px; padding-inline: 1.5rem; }
  .waiting { max-height: calc(100% - 1.5rem); overflow: auto; overflow-wrap: anywhere; }
  .player-note { overflow-wrap: anywhere; }
  @media (max-width: 600px) {
    .slate { transform: scale(.7) rotate(-10deg); margin-bottom: .2rem; }
    .empty p { margin-top: .25rem; font-size: .8125rem; }
    .join .action { font-size: .875rem; padding: .5rem 1rem; min-height: 44px; }
    .join p { font-size: .8125rem; margin-top: .5rem; }
    .waiting { padding: .5rem; gap: .35rem; }
    .player-note { padding: .75rem; }
  }
</style>
