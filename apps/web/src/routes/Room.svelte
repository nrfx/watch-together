<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import {
    Check,
    Copy,
    Hand,
    Home,
    Lock,
    Pause,
    Play,
    RotateCcw,
    RotateCw,
    Users,
    Wifi,
    WifiOff,
  } from '@lucide/svelte';
  import {
    parseVideoUrl,
    type Participant,
    type ParticipantStatus,
    type RoomState,
  } from '@watch-together/shared';
  import { fetchRoomMeta, verifyRoomPassword } from '../lib/api';
  import { Html5PlayerAdapter } from '../lib/players/html5Adapter';
  import type { PlayerError } from '../lib/players/types';
  import { loadProfile } from '../lib/profile';
  import { createRoomSocket, type RoomSocket } from '../lib/socket/roomSocket';
  import { ClockSync } from '../lib/sync/clockSync';
  import { SyncController } from '../lib/sync/syncController';
  import VideoStage from '../components/VideoStage.svelte';

  type Props = {
    roomId: string;
    onNavigateHome: () => void;
  };

  let { roomId, onNavigateHome }: Props = $props();

  const profile = loadProfile();
  let videoEl = $state<HTMLVideoElement | null>(null);

  let loadingMeta = $state(true);
  let fatalError = $state('');
  let needsPassword = $state(false);
  let passwordInput = $state('');
  let passwordError = $state('');
  let activePassword = $state<string | undefined>(undefined);

  let connected = $state(false);
  let joinedRoom = $state(false);
  let joinedPlayback = $state(false);
  let autoplayBlocked = $state(false);
  let holding = $state(false);
  let copied = $state(false);

  let roomState = $state<RoomState | null>(null);
  let participants = $state<Participant[]>([]);
  let sourceInput = $state('');
  let sourceError = $state('');
  let playerError = $state<PlayerError | null>(null);

  let driftSec = $state(0);
  let minRttMs = $state(0);

  let socket: RoomSocket | null = null;
  let clockSync: ClockSync | null = null;
  let adapter: Html5PlayerAdapter | null = null;
  let controller: SyncController | null = null;

  let waitingParticipants = $derived.by(() => {
    const ids = new Set(roomState?.waitingFor ?? []);
    return participants.filter((p) => ids.has(p.id));
  });

  function statusLabel(status: ParticipantStatus): string {
    switch (status) {
      case 'in_room':
        return 'в комнате';
      case 'watching':
        return 'смотрит';
      case 'buffering':
        return 'буферизует';
      case 'ad':
        return 'реклама';
      case 'disconnected':
        return 'отключился';
    }
  }

  function statusClass(status: ParticipantStatus): string {
    switch (status) {
      case 'watching':
        return 'text-ok';
      case 'buffering':
      case 'ad':
        return 'text-accent';
      case 'disconnected':
        return 'text-danger';
      default:
        return 'text-muted';
    }
  }

  function teardownRealtime(): void {
    controller?.destroy();
    controller = null;
    adapter?.destroy();
    adapter = null;
    clockSync?.stop();
    clockSync = null;
    socket?.disconnect();
    socket = null;
  }

  function ensurePlayerController(): void {
    if (!videoEl || !socket || !clockSync || controller) return;
    adapter = new Html5PlayerAdapter(videoEl);
    controller = new SyncController(
      adapter,
      clockSync,
      {
        sendCommand: (cmd) => {
          socket?.emit('sync:command', cmd, (res) => {
            if (!res.ok && res.state) {
              roomState = res.state;
              void controller?.applyRoomState(res.state);
            }
          });
        },
        sendBuffering: (buffering) => {
          socket?.emit('sync:buffering', { buffering });
        },
        sendAd: (inAd) => {
          socket?.emit('sync:ad', { inAd });
        },
        requestState: () => {
          socket?.emit('sync:requestState');
        },
        onAutoplayBlocked: (blocked) => {
          autoplayBlocked = blocked;
        },
        onError: (err) => {
          playerError = err;
        },
        onTelemetry: (t) => {
          driftSec = t.driftSec;
          minRttMs = t.minRttMs;
        },
      },
    );
    if (roomState) {
      void controller.applyRoomState(roomState);
    }
  }

  function joinSocketRoom(pwd?: string): void {
    if (!socket) return;
    socket.emit(
      'room:join',
      {
        roomId,
        clientId: profile.clientId,
        name: profile.name,
        avatar: profile.avatar,
        password: pwd,
      },
      (ack) => {
        if (!ack.ok) {
          if (ack.code === 'WRONG_PASSWORD') {
            needsPassword = true;
            passwordError = ack.message;
          } else {
            fatalError = ack.message;
          }
          return;
        }
        needsPassword = false;
        passwordError = '';
        fatalError = '';
        joinedRoom = true;
        roomState = ack.snapshot.state;
        participants = ack.snapshot.participants;
        sourceInput = ack.snapshot.state.source?.url ?? '';

        void clockSync?.syncNow().then(() => {
          clockSync?.startPeriodic();
          ensurePlayerController();
          if (roomState) {
            void controller?.applyRoomState(roomState);
          }
          if (joinedPlayback) {
            socket?.emit('participant:watching', { watching: true });
          }
        });
      },
    );
  }

  function connectSocket(pwd?: string): void {
    teardownRealtime();
    socket = createRoomSocket();
    clockSync = new ClockSync(
      (clientSentMs) =>
        new Promise((resolve, reject) => {
          if (!socket || !socket.connected) {
            reject(new Error('Нет соединения'));
            return;
          }
          const timer = setTimeout(() => reject(new Error('Таймаут ping')), 4_000);
          socket.emit('sync:ping', { clientSentMs }, (res) => {
            clearTimeout(timer);
            resolve(res);
          });
        }),
    );

    socket.on('connect', () => {
      connected = true;
      joinSocketRoom(pwd ?? activePassword);
    });

    socket.on('disconnect', () => {
      connected = false;
    });

    socket.on('room:state', (payload) => {
      roomState = payload.state;
      if (payload.reason === 'load' && payload.state.source) {
        sourceInput = payload.state.source.url;
        holding = false;
      }
      if (payload.reason === 'continue_without_waiting') {
        holding = false;
      }
      ensurePlayerController();
      void controller?.applyRoomState(payload.state);
    });

    socket.on('room:participants', (payload) => {
      participants = payload.participants;
      const self = payload.participants.find((p) => p.id === profile.clientId);
      if (self) {
        holding = self.waitingReasons.manual;
      }
    });

    socket.on('room:error', (err) => {
      fatalError = err.message;
    });
  }

  async function initRoom(): Promise<void> {
    loadingMeta = true;
    fatalError = '';
    const meta = await fetchRoomMeta(roomId);
    loadingMeta = false;
    if (!meta.ok) {
      fatalError = meta.error;
      return;
    }
    if (meta.data.hasPassword) {
      let cachedPwd: string | null = null;
      try {
        cachedPwd = sessionStorage.getItem(`wt_room_pwd_${roomId}`);
      } catch {
        cachedPwd = null;
      }
      if (cachedPwd) {
        const verified = await verifyRoomPassword(roomId, cachedPwd);
        if (verified.ok) {
          activePassword = cachedPwd;
          needsPassword = false;
          connectSocket(cachedPwd);
          return;
        }
        try {
          sessionStorage.removeItem(`wt_room_pwd_${roomId}`);
        } catch {
          // Ignore sessionStorage failures.
        }
      }
      needsPassword = true;
      return;
    }
    connectSocket();
  }

  async function handlePasswordSubmit(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    passwordError = '';
    const pwd = passwordInput.trim();
    if (!pwd) {
      passwordError = 'Введите пароль.';
      return;
    }
    const res = await verifyRoomPassword(roomId, pwd);
    if (!res.ok) {
      passwordError = res.error;
      return;
    }
    activePassword = pwd;
    try {
      sessionStorage.setItem(`wt_room_pwd_${roomId}`, pwd);
    } catch {
      // Ignore sessionStorage failures.
    }
    needsPassword = false;
    connectSocket(pwd);
  }

  function handleLoadSource(rawUrl: string): void {
    sourceError = '';
    const parsed = parseVideoUrl(rawUrl);
    if (!parsed.ok) {
      sourceError = parsed.error;
      return;
    }
    ensurePlayerController();
    controller?.userLoad(parsed.source);
  }

  async function handleJoinPlayback(): Promise<void> {
    ensurePlayerController();
    joinedPlayback = true;
    socket?.emit('participant:watching', { watching: true });
    await controller?.joinPlayback();
  }

  async function handleRetryPlay(): Promise<void> {
    await controller?.retryPlay();
  }

  function handleTogglePlay(): void {
    if (!roomState?.source) return;
    if (roomState.playing) {
      controller?.userPause();
    } else {
      controller?.userPlay();
    }
  }

  function handleSeekBy(deltaSec: number): void {
    if (!adapter || !roomState?.source) return;
    controller?.userSeek(adapter.getTime() + deltaSec);
  }

  function handleToggleHold(): void {
    const next = !holding;
    holding = next;
    socket?.emit('sync:hold', { holding: next });
  }

  function handleContinueWithoutWaiting(): void {
    socket?.emit('sync:continueWithoutWaiting');
  }

  async function handleCopyLink(): Promise<void> {
    try {
      await navigator.clipboard.writeText(window.location.href);
      copied = true;
      setTimeout(() => {
        copied = false;
      }, 2_000);
    } catch {
      // Fallback: leave link selectable in address bar.
    }
  }

  $effect(() => {
    if (videoEl && joinedRoom && socket && clockSync && !controller) {
      ensurePlayerController();
    }
  });

  onMount(() => {
    void initRoom();
  });

  onDestroy(() => {
    teardownRealtime();
  });
</script>

<div class="mx-auto flex min-h-dvh w-full max-w-5xl flex-col gap-4 px-3 py-4 sm:px-6">
  <header class="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border bg-surface px-4 py-3">
    <div class="flex items-center gap-2">
      <button
        type="button"
        onclick={onNavigateHome}
        aria-label="На главную"
        class="flex min-h-11 min-w-11 items-center justify-center rounded-xl border border-border bg-surface-2 text-ink transition-colors hover:border-accent"
      >
        <Home size={18} />
      </button>
      <div class="flex items-center gap-2 text-sm">
        {#if connected}
          <Wifi size={16} class="text-ok" />
          <span class="text-muted">В сети</span>
        {:else}
          <WifiOff size={16} class="text-danger" />
          <span class="text-danger">Переподключение…</span>
        {/if}
      </div>
    </div>

    <div class="flex flex-wrap items-center gap-3" data-testid="participants-list">
      <Users size={16} class="text-muted" />
      {#each participants as p (p.id)}
        <div
          class="flex items-center gap-1.5 rounded-lg bg-surface-2 px-2.5 py-1.5 text-sm"
          data-testid={`participant-${p.id === profile.clientId ? 'self' : 'partner'}`}
        >
          <span>{p.avatar}</span>
          <span class="font-medium text-ink">{p.name}</span>
          <span class={statusClass(p.status)}>· {statusLabel(p.status)}</span>
        </div>
      {/each}
    </div>

    <button
      type="button"
      onclick={handleCopyLink}
      data-testid="copy-link-btn"
      class="flex min-h-11 items-center gap-2 rounded-xl border border-border bg-surface-2 px-3 text-sm font-medium text-ink transition-colors hover:border-accent"
    >
      {#if copied}
        <Check size={16} class="text-ok" />
        Скопировано
      {:else}
        <Copy size={16} />
        Скопировать ссылку
      {/if}
    </button>
  </header>

  {#if loadingMeta}
    <div class="rounded-2xl border border-border bg-surface p-8 text-center text-muted">
      Загружаем комнату…
    </div>
  {:else if fatalError}
    <div
      role="alert"
      data-testid="room-error"
      class="flex flex-col items-center gap-4 rounded-2xl border border-danger/50 bg-danger/10 p-8 text-center"
    >
      <p class="text-base text-danger">{fatalError}</p>
      <button
        type="button"
        onclick={onNavigateHome}
        class="min-h-11 rounded-xl bg-surface-2 px-4 text-sm font-medium text-ink hover:border-accent"
      >
        Вернуться на главную
      </button>
    </div>
  {:else if needsPassword}
    <form
      onsubmit={handlePasswordSubmit}
      class="mx-auto flex w-full max-w-md flex-col gap-4 rounded-2xl border border-border bg-surface p-6"
    >
      <div class="flex items-center gap-2 text-ink">
        <Lock size={18} class="text-accent" />
        <h1 class="text-lg font-medium">Комната защищена паролем</h1>
      </div>
      <input
        type="password"
        bind:value={passwordInput}
        placeholder="Введите пароль комнаты"
        data-testid="room-password-input"
        class="min-h-11 rounded-xl border border-border bg-bg px-3 text-ink outline-none focus:border-accent"
      />
      {#if passwordError}
        <p role="alert" data-testid="password-error" class="text-sm text-danger">
          {passwordError}
        </p>
      {/if}
      <button
        type="submit"
        data-testid="room-password-submit"
        class="min-h-11 rounded-xl bg-accent px-4 font-medium text-bg hover:bg-accent-hover"
      >
        Войти в комнату
      </button>
    </form>
  {:else}
    <form
      onsubmit={(e) => {
        e.preventDefault();
        handleLoadSource(sourceInput);
      }}
      class="flex flex-col gap-2 sm:flex-row"
    >
      <input
        type="text"
        bind:value={sourceInput}
        placeholder="Вставьте ссылку на .mp4, .webm или .m3u8"
        data-testid="source-url-input"
        class="min-h-11 flex-1 rounded-xl border border-border bg-surface px-3 text-ink outline-none focus:border-accent"
      />
      <div class="flex gap-2">
        <button
          type="submit"
          data-testid="load-source-btn"
          class="min-h-11 flex-1 rounded-xl bg-accent px-4 font-medium text-bg transition-colors hover:bg-accent-hover sm:flex-none"
        >
          Загрузить
        </button>
        <button
          type="button"
          onclick={() => {
            sourceInput = '/test-video.mp4';
            handleLoadSource('/test-video.mp4');
          }}
          data-testid="load-test-video-btn"
          class="min-h-11 flex-1 rounded-xl border border-border bg-surface-2 px-4 text-sm font-medium text-ink transition-colors hover:border-accent sm:flex-none"
        >
          Тестовое видео
        </button>
      </div>
    </form>

    {#if sourceError}
      <p role="alert" class="text-sm text-danger">{sourceError}</p>
    {/if}

    <VideoStage
      bind:videoEl
      hasSource={roomState?.source !== null && roomState?.source !== undefined}
      {joinedPlayback}
      {autoplayBlocked}
      {waitingParticipants}
      error={playerError}
      onJoinPlayback={handleJoinPlayback}
      onRetryPlay={handleRetryPlay}
      onContinueWithoutWaiting={handleContinueWithoutWaiting}
    />

    <div class="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border bg-surface px-4 py-3">
      <div class="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onclick={handleTogglePlay}
          disabled={!roomState?.source || !joinedPlayback}
          data-testid="toggle-play-btn"
          class="flex min-h-11 items-center gap-2 rounded-xl bg-accent px-4 font-medium text-bg transition-colors hover:bg-accent-hover disabled:opacity-40"
        >
          {#if roomState?.playing}
            <Pause size={18} />
            Пауза
          {:else}
            <Play size={18} />
            Воспроизвести
          {/if}
        </button>
        <button
          type="button"
          onclick={() => handleSeekBy(-10)}
          disabled={!roomState?.source || !joinedPlayback}
          data-testid="seek-back-btn"
          class="flex min-h-11 items-center gap-1.5 rounded-xl border border-border bg-surface-2 px-3 text-sm font-medium text-ink hover:border-accent disabled:opacity-40"
        >
          <RotateCcw size={16} />
          −10 с
        </button>
        <button
          type="button"
          onclick={() => handleSeekBy(10)}
          disabled={!roomState?.source || !joinedPlayback}
          data-testid="seek-forward-btn"
          class="flex min-h-11 items-center gap-1.5 rounded-xl border border-border bg-surface-2 px-3 text-sm font-medium text-ink hover:border-accent disabled:opacity-40"
        >
          <RotateCw size={16} />
          +10 с
        </button>
        <button
          type="button"
          onclick={handleToggleHold}
          disabled={!roomState?.source}
          data-testid="hold-btn"
          class="flex min-h-11 items-center gap-1.5 rounded-xl border px-3 text-sm font-medium transition-colors disabled:opacity-40 {holding
            ? 'border-accent bg-accent/20 text-accent'
            : 'border-border bg-surface-2 text-ink hover:border-accent'}"
        >
          <Hand size={16} />
          {holding ? 'Снять ожидание' : 'Подожди меня'}
        </button>
      </div>

      <div
        class="flex items-center gap-3 text-xs text-muted tabular-nums"
        data-testid="sync-debug"
      >
        <span>seq: {roomState?.seq ?? 0}</span>
        <span>расхождение: {driftSec.toFixed(2)} с</span>
        <span>RTT: {Math.round(minRttMs)} мс</span>
      </div>
    </div>
  {/if}
</div>
