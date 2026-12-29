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
  import { createLazyPlayerAdapter } from '../lib/players/createPlayerAdapter';
  import type { PlayerAdapter, PlayerError } from '../lib/players/types';
  import { loadProfile } from '../lib/profile';
  import {
    isDebugModeEnabled,
    SyncDiagnostics,
  } from '../lib/diagnostics/syncDiagnostics';
  import { createRoomSocket, type RoomSocket } from '../lib/socket/roomSocket';
  import { ClockSync } from '../lib/sync/clockSync';
  import { SyncController } from '../lib/sync/syncController';
  import SyncDiagnosticsPanel from '../components/SyncDiagnosticsPanel.svelte';
  import ChatPanel from '../lib/chat/ChatPanel.svelte';
  import VideoStage from '../components/VideoStage.svelte';

  type Props = {
    roomId: string;
    onNavigateHome: () => void;
  };

  let { roomId, onNavigateHome }: Props = $props();

  const profile = loadProfile();
  let videoEl = $state<HTMLVideoElement | null>(null);
  let embedEl = $state<HTMLDivElement | null>(null);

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
  let playerUnresponsive = $state(false);
  let adblockHintDismissed = $state(false);
  let holding = $state(false);
  let copied = $state(false);

  let roomState = $state<RoomState | null>(null);
  let participants = $state<Participant[]>([]);
  let sourceInput = $state('');
  let sourceError = $state('');
  let playerError = $state<PlayerError | null>(null);

  let driftSec = $state(0);
  let minRttMs = $state(0);

  let socket = $state.raw<RoomSocket | null>(null);
  let uploadToken = $state('');
  let clockSync: ClockSync | null = null;
  let adapter: PlayerAdapter | null = null;
  let controller: SyncController | null = null;
  let clockSynced = $state(false);
  let initialClockSyncPromise: Promise<{ offsetMs: number; minRttMs: number }> | null = null;

  type DiagnosticsWindow = Window & {
    __watchTogetherDiagnostics?: SyncDiagnostics;
  };

  const debugEnabled = isDebugModeEnabled();
  let diagnostics = $state<SyncDiagnostics | null>(null);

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
    clockSynced = false;
    initialClockSyncPromise = null;
    diagnostics?.detachMedia();
    socket?.disconnect();
    socket = null;
  }

  function ensurePlayerController(): boolean {
    if (!videoEl || !socket || !clockSync || !clockSynced || controller) return false;
    const diag = diagnostics;
    const rawAdapter = createLazyPlayerAdapter({
      getVideoElement: () => videoEl,
      getEmbedContainer: () => embedEl,
      onDebug: diag ? (evt) => diag.recordAdapterDebug(evt) : undefined,
    });
    if (diag) {
      diag.attachVideo(videoEl);
      adapter = diag.instrumentAdapter(rawAdapter);
    } else {
      adapter = rawAdapter;
    }
    controller = new SyncController(
      adapter,
      clockSync,
      {
        sendCommand: (cmd) => {
          diagnostics?.recordCommandSent(cmd);
          socket?.emit('sync:command', cmd, (res) => {
            diagnostics?.recordCommandAck(cmd, res);
            if (!res.ok && res.state) {
              roomState = res.state;
              void controller?.applyRoomState(res.state);
            }
          });
        },
        sendBuffering: (buffering) => {
          diagnostics?.recordReportedBuffering(buffering);
          socket?.emit('sync:buffering', { buffering });
        },
        sendAd: (inAd) => {
          diagnostics?.recordEvent('sync:ad_sent', { inAd });
          socket?.emit('sync:ad', { inAd });
        },
        requestState: () => {
          diagnostics?.recordEvent('sync:request_state_sent');
          socket?.emit('sync:requestState');
        },
        onAutoplayBlocked: (blocked) => {
          diagnostics?.recordAutoplayBlocked(blocked);
          autoplayBlocked = blocked;
        },
        onError: (err) => {
          if (err) {
            diagnostics?.recordPlayerError(err.code, err);
          }
          playerError = err;
        },
        onPlayerUnresponsive: (unresponsive) => {
          diagnostics?.recordEvent('player:unresponsive', { unresponsive });
          playerUnresponsive = unresponsive;
          if (unresponsive) {
            adblockHintDismissed = false;
          }
        },
        onTelemetry: (t) => {
          diagnostics?.recordTelemetry(t);
          driftSec = t.driftSec;
          minRttMs = t.minRttMs;
        },
      },
    );
    diagnostics?.recordControllerCreated();
    if (roomState) {
      void controller.applyRoomState(roomState);
    }
    return true;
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
        diagnostics?.recordRoomJoinAck(ack);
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
        uploadToken = ack.uploadToken;
        joinedRoom = true;
        roomState = ack.snapshot.state;
        participants = ack.snapshot.participants;
        sourceInput = ack.snapshot.state.source?.url ?? '';

        const currentClockSync = clockSync;
        const syncStartPerf = diagnostics ? performance.now() : 0;
        const syncPromise = clockSync?.syncNow() ?? null;
        initialClockSyncPromise = syncPromise;
        void syncPromise?.then((result) => {
          if (clockSync !== currentClockSync) return;
          if (diagnostics && result) {
            diagnostics.recordClockSyncCompleted(
              'room_join',
              result,
              performance.now() - syncStartPerf,
            );
          }
          clockSynced = true;
          clockSync?.startPeriodic();
          const created = ensurePlayerController();
          if (!created && roomState) {
            void controller?.applyRoomState(roomState);
          }
          if (joinedPlayback) {
            socket?.emit('participant:watching', { watching: true });
            if (controller && !controller.isJoinedPlayback()) {
              void controller.joinPlayback();
            }
          }
        });
      },
    );
  }

  function connectSocket(pwd?: string): void {
    teardownRealtime();
    socket = createRoomSocket();
    const diag = diagnostics;
    if (diag) {
      clockSync = new ClockSync(
        (clientSentMs) =>
          new Promise((resolve, reject) => {
            if (!socket || !socket.connected) {
              reject(new Error('Нет соединения'));
              return;
            }
            const perfStart = performance.now();
            const timer = setTimeout(() => {
              diag.recordPingTimeout(clientSentMs);
              reject(new Error('Таймаут ping'));
            }, 4_000);
            socket.emit('sync:ping', { clientSentMs }, (res) => {
              clearTimeout(timer);
              const t1 = Date.now();
              const rttDateMs = Math.max(0, t1 - clientSentMs);
              const rttPerfMs = Math.max(0, performance.now() - perfStart);
              diag.recordPing({
                clientSentMs,
                serverMs: res.serverMs,
                rttDateMs,
                rttPerfMs,
                sampleOffsetMs: res.serverMs - (clientSentMs + rttDateMs / 2),
              });
              resolve(res);
            });
          }),
        {
          onUpdate: (offsetMs, nextMinRttMs) => {
            diag.recordClockSyncUpdate(offsetMs, nextMinRttMs);
          },
        },
      );
      diag.attachClockSync(clockSync);
    } else {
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
    }

    socket.on('connect', () => {
      connected = true;
      diagnostics?.recordSocketConnect();
      joinSocketRoom(pwd ?? activePassword);
    });

    socket.on('disconnect', (reason) => {
      uploadToken = '';
      connected = false;
      diagnostics?.recordSocketDisconnect(reason);
    });

    if (diag) {
      socket.on('connect_error', (err) => {
        diag.recordSocketError('connect_error', err.message);
      });
    }

    socket.on('room:state', (payload) => {
      diagnostics?.recordRoomStateEvent(payload);
      roomState = payload.state;
      if (payload.reason === 'load' && payload.state.source) {
        sourceInput = payload.state.source.url;
        holding = false;
      }
      if (payload.reason === 'continue_without_waiting') {
        holding = false;
      }
      if (clockSynced) {
        ensurePlayerController();
        void controller?.applyRoomState(payload.state);
      }
    });

    socket.on('room:participants', (payload) => {
      participants = payload.participants;
      const self = payload.participants.find((p) => p.id === profile.clientId);
      if (self) {
        holding = self.waitingReasons.manual;
      }
    });

    socket.on('room:error', (err) => {
      diagnostics?.recordSocketError(err.code, err.message);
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

  async function handleLoadSource(rawUrl: string): Promise<void> {
    sourceError = '';
    const parsed = parseVideoUrl(rawUrl);
    if (!parsed.ok) {
      sourceError = parsed.error;
      return;
    }
    if (!clockSynced && initialClockSyncPromise) {
      await initialClockSyncPromise;
    }
    ensurePlayerController();
    controller?.userLoad(parsed.source);
  }

  async function handleJoinPlayback(): Promise<void> {
    if (!clockSynced && initialClockSyncPromise) {
      await initialClockSyncPromise;
    }
    ensurePlayerController();
    diagnostics?.recordJoinPlaybackClicked();
    joinedPlayback = true;
    socket?.emit('participant:watching', { watching: true });
    await controller?.joinPlayback();
  }

  async function handleRetryPlay(): Promise<void> {
    diagnostics?.recordEvent('user:retry_play');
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
    diagnostics?.recordEvent('user:hold_toggled', { holding: next });
    socket?.emit('sync:hold', { holding: next });
  }

  function handleContinueWithoutWaiting(): void {
    diagnostics?.recordEvent('user:continue_without_waiting');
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
    if (videoEl && joinedRoom && clockSynced && socket && clockSync && !controller) {
      ensurePlayerController();
    }
  });

  onMount(() => {
    if (debugEnabled) {
      const diag = new SyncDiagnostics({
        roomId,
        clientId: profile.clientId,
        clientName: profile.name,
      });
      diagnostics = diag;
      if (typeof window !== 'undefined') {
        (window as DiagnosticsWindow).__watchTogetherDiagnostics = diag;
      }
    }
    void initRoom();
  });

  onDestroy(() => {
    teardownRealtime();
    if (diagnostics) {
      diagnostics.destroy();
      if (typeof window !== 'undefined') {
        const win = window as DiagnosticsWindow;
        if (win.__watchTogetherDiagnostics === diagnostics) {
          delete win.__watchTogetherDiagnostics;
        }
      }
    }
  });
</script>

<div class="mx-auto flex min-h-dvh w-full max-w-[1344px] flex-col gap-4 px-3 py-4 sm:px-6">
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
        placeholder="YouTube, VK Видео, Rutube, .mp4/.m3u8 или код <iframe>"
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

    <div class="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1fr)_350px]">
      <div class="flex min-w-0 flex-col gap-4">
        <VideoStage
          {socket}
          bind:videoEl
          bind:embedEl
          sourceKind={roomState?.source?.kind ?? null}
          sourceUrl={roomState?.source?.url ?? null}
          hasSource={roomState?.source !== null && roomState?.source !== undefined}
          {joinedPlayback}
          {autoplayBlocked}
          playerUnresponsive={playerUnresponsive && !adblockHintDismissed}
          {waitingParticipants}
          error={playerError}
          onJoinPlayback={handleJoinPlayback}
          onRetryPlay={handleRetryPlay}
          onContinueWithoutWaiting={handleContinueWithoutWaiting}
          onDismissUnresponsiveHint={() => {
            adblockHintDismissed = true;
          }}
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
      </div>
      {#if joinedRoom && socket}
        <ChatPanel {socket} selfId={profile.clientId} {uploadToken} />
      {/if}
    </div>
  {/if}

  {#if diagnostics}
    <SyncDiagnosticsPanel {diagnostics} />
  {/if}
</div>
