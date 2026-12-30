<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import {
    Check, CircleAlert, Copy, Film, Hand, Link2, LockKeyhole, Maximize, MessageCircle,
    Minimize, Pause, Play, RotateCcw, RotateCw, WifiOff, X,
  } from '@lucide/svelte';
  import ManualSyncBar from '../components/ManualSyncBar.svelte';
  import Brand from '../components/Brand.svelte';
  import { Cinema } from '../lib/mobile/fullscreen.svelte';
  import { followViewport } from '../lib/mobile/visualViewport';
  import {
    parseVideoUrl,
    type ManualAction,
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

  let linkDialog: HTMLDialogElement;
  let theater = $state<HTMLElement>();
  let idle = $state(false);
  let idleTimer: ReturnType<typeof setTimeout>;
  const manual = $derived(roomState?.source?.kind === 'external');
  const cinema = new Cinema(() => (joinedPlayback || manual) && Boolean(roomState?.source));
  const playing = $derived(!manual && joinedPlayback && roomState?.playing && !autoplayBlocked &&
    !playerError && connected && !roomState.waitingFor.length);
  const canPlay = $derived(connected && joinedPlayback && Boolean(roomState?.source));

  function wake() {
    clearTimeout(idleTimer);
    idle = false;
    if (playing) idleTimer = setTimeout(() => idle = true, 3200);
  }

  $effect(() => {
    wake();
    return () => clearTimeout(idleTimer);
  });

  onMount(() => {
    const stopViewport = followViewport();
    const stopCinema = cinema.listen();
    return () => {
      stopViewport();
      stopCinema();
    };
  });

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

  const debugYoutube = $derived(debugEnabled && cinema.overlay && roomState?.source?.kind === 'youtube');
  $effect(() => {
    const diag = diagnostics;
    const container = embedEl;
    const screen = theater;
    if (!debugYoutube || !diag || !container || !screen) return;

    const view = window.visualViewport;
    const measure = () => {
      const frame = container.querySelector('iframe') ?? container;
      const rect = frame.getBoundingClientRect();
      // Compare two client rects. Safari can already include the pan in rect.left.
      const bounds = screen.getBoundingClientRect();
      diag.recordEvent('youtube:layout', {
        viewportWidth: view?.width ?? window.innerWidth,
        viewportHeight: view?.height ?? window.innerHeight,
        offsetLeft: view?.offsetLeft ?? 0, scale: view?.scale ?? 1,
        theaterLeft: bounds.left, theaterWidth: bounds.width,
        width: rect.width, height: rect.height,
        left: rect.left - bounds.left, right: bounds.right - rect.right,
      });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    observer.observe(screen);
    let frameId = 0;
    const onPan = () => {
      cancelAnimationFrame(frameId);
      frameId = requestAnimationFrame(measure);
    };
    view?.addEventListener('scroll', onPan);
    return () => {
      observer.disconnect();
      view?.removeEventListener('scroll', onPan);
      cancelAnimationFrame(frameId);
    };
  });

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
            if (!res.ok && (res.code === 'VALIDATION_ERROR' || res.code === 'RATE_LIMIT')) {
              sourceError = res.message;
            }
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
      participants = [];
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

  function sendManual(action: ManualAction) {
    if (!manual || !roomState || !socket?.connected || !clockSynced) return;
    sourceError = '';
    socket.emit('sync:command', { type: 'manual', action, baseSeq: roomState.seq }, res => {
      if (!res.ok) sourceError = res.message;
    });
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
      linkDialog.showModal();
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

<svelte:window onpointermove={wake} onpointerdown={wake} onkeydown={wake} />

<main class="room" data-idle={idle && playing} data-watching={joinedPlayback}>
  <header class="top">
    <button class="home" onclick={onNavigateHome} aria-label="На главную" title="На главную">
      <Brand />
    </button>
    {#if joinedRoom}
      <div class="people" data-testid="participants-list">
        {#each participants as p (p.id)}
          <div class="person" data-testid={'participant-' + (p.id === profile.clientId ? 'self' : 'partner')}
            title={p.name + ' · ' + statusLabel(p.status)}>
            <span class="portrait">{p.avatar}</span>
            <div class="min-w-0">
              <div class="truncate text-sm font-medium">{p.name}</div>
              <div class={'truncate text-xs ' + statusClass(p.status)}>{statusLabel(p.status)}</div>
            </div>
          </div>
        {/each}
      </div>
      <button onclick={handleCopyLink} data-testid="copy-link-btn" class="quiet invite"
        aria-label={copied ? 'Скопировано' : 'Скопировать ссылку'} title="Скопировать ссылку">
        {#if copied}<Check size={18} class="text-ok"/><span>Скопировано</span>
        {:else}<Copy size={17}/><span>Пригласить</span>{/if}
      </button>
    {/if}
  </header>

  <dialog bind:this={linkDialog} aria-label="Приглашение">
    <div class="mb-3 flex items-center justify-between">
      <h2 class="font-semibold">Скопируйте ссылку на комнату</h2>
      <button class="tool" aria-label="Закрыть" onclick={() => linkDialog.close()}><X size={18}/></button>
    </div>
    <input class="w-full rounded-xl bg-bg p-3" aria-label="Ссылка на комнату" readonly
      value={window.location.href} onfocus={e => e.currentTarget.select()} onclick={e => e.currentTarget.select()} />
  </dialog>

  {#if loadingMeta}
    <div role="status" class="notice"><Film size={34} class="text-accent"/>Загружаем комнату…</div>
  {:else if fatalError}
    <div role="alert" data-testid="room-error" class="notice">
      <CircleAlert size={36} class="text-danger" />
      <h1>Не удалось войти</h1>
      <p class="text-muted">{fatalError}</p>
      <div class="flex flex-wrap justify-center gap-2">
        <button onclick={onNavigateHome} class="quiet">На главную</button>
        <button onclick={() => window.location.reload()} class="action">Повторить</button>
      </div>
    </div>
  {:else if needsPassword}
    <form onsubmit={handlePasswordSubmit} class="notice">
      <LockKeyhole size={32} class="text-accent" />
      <h1>Закрытая комната</h1>
      <label class="field w-full px-4">
        <input type="password" bind:value={passwordInput} autocomplete="current-password"
          aria-label="Пароль комнаты" placeholder="Введите пароль комнаты" data-testid="room-password-input" />
      </label>
      {#if passwordError}
        <p role="alert" data-testid="password-error" class="text-sm text-danger">{passwordError}</p>
      {/if}
      <button type="submit" data-testid="room-password-submit" class="action w-full">Войти в комнату</button>
    </form>
  {:else}
    <div class="theater" bind:this={theater} data-testid="theater" data-source={roomState?.source?.kind}
      data-full={cinema.full} data-overlay={cinema.overlay} data-chat={cinema.chat}>
      <div class="screen">
        <form class="source" onsubmit={event => {
          event.preventDefault();
          void handleLoadSource(sourceInput);
        }}>
          <div class="field min-w-0 flex-1 gap-3 pl-4 pr-1">
            <Link2 size={19}/>
            <input type="text" bind:value={sourceInput} aria-label="Ссылка на видео или код вставки"
              autocapitalize="off" spellcheck="false" placeholder="Ссылка на видео"
              data-testid="source-url-input"/>
            <button type="submit" data-testid="load-source-btn" class="action" disabled={!connected}>Загрузить</button>
          </div>
          <button type="button" class="quiet sample" data-testid="load-test-video-btn"
            title="Тестовое видео" aria-label="Тестовое видео" disabled={!connected}
            onclick={() => { sourceInput = '/test-video.mp4'; void handleLoadSource(sourceInput); }}>
            <Film size={18}/><span>Тестовое видео</span>
          </button>
        </form>
        {#if sourceError}
          <p role="alert" class="text-sm text-danger">{sourceError}</p>
        {/if}

        <VideoStage
          {socket}
          bind:videoEl
          bind:embedEl
          sourceKind={roomState?.source?.kind ?? null}
          sourceUrl={roomState?.source?.url ?? null}
          hasSource={Boolean(roomState?.source)}
          {joinedPlayback}
          {autoplayBlocked}
          playerUnresponsive={playerUnresponsive && !adblockHintDismissed}
          {waitingParticipants}
          error={playerError}
          onJoinPlayback={handleJoinPlayback}
          onRetryPlay={handleRetryPlay}
          onContinueWithoutWaiting={handleContinueWithoutWaiting}
          onDismissUnresponsiveHint={() => adblockHintDismissed = true}
        />

        <div class="controls" role="group" aria-label="Управление просмотром">
          {#if manual && roomState}
            <ManualSyncBar room={roomState} serverNow={() => clockSync?.serverNowMs() ?? Date.now()}
              disabled={!connected || !uploadToken || !clockSynced} send={sendManual} />
          {:else}
            <button type="button" onclick={handleTogglePlay} disabled={!canPlay}
              aria-label={roomState?.playing ? 'Пауза' : 'Воспроизвести'} data-testid="toggle-play-btn" class="action transport">
              {#if roomState?.playing}<Pause size={18} fill="currentColor"/>{:else}<Play size={18} fill="currentColor"/>{/if}
            </button>
            <button onclick={() => handleSeekBy(-10)} disabled={!canPlay}
              data-testid="seek-back-btn" aria-label="Назад на 10 секунд" class="tool">
              <RotateCcw size={18}/><span>10</span>
            </button>
            <button onclick={() => handleSeekBy(10)} disabled={!canPlay}
              data-testid="seek-forward-btn" aria-label="Вперёд на 10 секунд" class="tool">
              <RotateCw size={18}/><span>10</span>
            </button>
            <button onclick={handleToggleHold} disabled={!roomState?.source || !connected}
              data-testid="hold-btn" class="tool hold" aria-pressed={holding}
              aria-label={holding ? 'Снять ожидание' : 'Подожди меня'}>
              <Hand size={18}/><span>{holding ? 'Снять ожидание' : 'Подожди меня'}</span>
            </button>
          {/if}
          {#if debugYoutube}
            <span class="text-xs text-muted" data-testid="youtube-layout">16:9</span>
          {/if}
          <button class="tool chat-toggle" aria-label={cinema.chat ? 'Скрыть чат' : 'Показать чат'}
            aria-expanded={cinema.chat} data-testid="toggle-chat-btn" onclick={() => cinema.toggleChat()}>
            <MessageCircle size={19}/><span>Чат</span>
          </button>
          <button class="tool" aria-label={cinema.full ? 'Выйти из полноэкранного режима' : 'На весь экран'}
            data-testid="fullscreen-btn" onclick={() => { if (theater) void cinema.toggleScreen(theater); }}>
            {#if cinema.full}<Minimize size={20}/>{:else}<Maximize size={20}/>{/if}
          </button>
        </div>
        {#if !connected}
          <p class="connection" role="status" data-testid="connection-state">
            <WifiOff size={17}/> {joinedRoom ? 'Связь потеряна. Переподключаемся…' : 'Подключаемся…'}
          </p>
        {/if}
      </div>
      {#if joinedRoom && socket}
        <div class="chat-dock" hidden={!cinema.chat}>
          <ChatPanel {socket} selfId={profile.clientId} {uploadToken} visible={cinema.chat}
            onClose={() => cinema.toggleChat()} />
        </div>
      {/if}
    </div>
    <div class="text-xs text-muted" hidden={!debugEnabled} data-testid="sync-debug">
      seq: {roomState?.seq ?? 0} · расхождение {driftSec.toFixed(2)} с · RTT {Math.round(minRttMs)} мс
    </div>
  {/if}
  {#if diagnostics}
    <SyncDiagnosticsPanel {diagnostics} />
  {/if}
</main>

<style>
  .room {
    --gutter: clamp(12px, 3vw, 48px);
    display: flex;
    flex-direction: column;
    gap: 1rem;
    width: min(100%, 1640px);
    min-height: 100dvh;
    margin-inline: auto;
    padding: calc(1rem + var(--safe-top)) max(var(--gutter), var(--safe-right)) calc(1rem + var(--safe-bottom)) max(var(--gutter), var(--safe-left));
  }
  .top, .source, .controls, .people, .person { display: flex; align-items: center; }
  .top { gap: 1.5rem; min-height: 48px; }
  .home { display: inline-flex; align-items: center; }
  .people { flex: 1; justify-content: safe center; gap: 1.5rem; overflow-x: auto; scrollbar-width: thin; }
  .person { flex-shrink: 0; gap: .6rem; max-width: 13rem; }
  .portrait { display: grid; place-content: center; width: 38px; height: 38px; flex-shrink: 0;
    font-size: 1.25rem; background: var(--color-surface-2); border-radius: 50%; }
  .invite { flex-shrink: 0; }
  .notice { width: min(100%, 380px); margin: auto; display: flex; flex-direction: column; gap: 1rem;
    align-items: center; text-align: center; padding-bottom: 5rem; }
  .notice h1 { font-size: 1.65rem; font-weight: 650; letter-spacing: -.035em; }
  .source { gap: .75rem; }
  .sample { min-height: 52px; }
  .theater { display: grid; gap: 1.25rem; min-width: 0; grid-template-columns: minmax(0, 1fr) 344px; }
  .theater[data-chat=false] { grid-template-columns: minmax(0, 1fr); }
  .screen { display: flex; flex-direction: column; gap: .875rem; min-width: 0; min-height: 0; position: relative; }
  .chat-dock { min-height: 0; min-width: 0; contain: size; }
  .controls { gap: .25rem; padding: 5px 8px; border-radius: 1rem; background: var(--color-surface); }
  .controls button { gap: .35rem; padding-inline: .75rem; }
  .controls .transport { border-radius: 50%; margin-right: .25rem; }
  .hold[aria-pressed=true], .chat-toggle[aria-expanded=true] { color: var(--color-accent); }
  .controls .chat-toggle { margin-left: auto; }
  .connection {
    display: flex; gap: 8px; align-items: center; justify-content: center;
    position: absolute; z-index: 15; left: 50%; transform: translateX(-50%); top: 20%;
    width: max-content; max-width: 95%; padding: 12px; border-radius: .75rem;
    background: var(--color-surface); font-size: .875rem; color: var(--color-accent);
  }

  .top, .source, .controls { transition: opacity 180ms ease-out; }
  .room[data-idle=true] :is(.top, .source, .controls):not(:has(:focus-visible)) { opacity: 0; }
  .room[data-idle=true] :is(.top, .source, .controls):not(:has(:focus-visible)) button { pointer-events: none; }
  .room[data-idle=true] .source:not(:has(:focus-visible)) input { pointer-events: none; }

  @media (min-width: 961px) {
    .theater:not([data-full=true]) :global(.picture) { max-height: max(320px, calc(100dvh - 248px)); }
    .theater:not([data-full=true]) .chat-dock { min-height: 470px; }
  }
  @media (max-width: 960px) {
    .room { gap: 10px; padding-top: calc(8px + var(--safe-top)); padding-bottom: calc(8px + var(--safe-bottom)); }
    .top { gap: .7rem; }
    .people { gap: .85rem; }
    .person { gap: 6px; max-width: 145px; }
    .portrait { width: 30px; height: 30px; font-size: 1rem; }
    .theater { flex: 1; grid-template-columns: minmax(0, 1fr); grid-template-rows: auto minmax(255px, 1fr); gap: 10px; }
    .theater[data-chat=false] { grid-template-rows: auto; }
    .screen { gap: 8px; }
    .chat-dock { min-height: 255px; }
    .room:not(:has(.notice)) { height: var(--vvh, 100dvh); min-height: 0; }
    .source { gap: 6px; }
    .source .field { min-height: 48px; padding-left: 10px; gap: 7px; }
    .source .action { padding-inline: .8rem; }
    .sample { min-height: 48px; }
    .controls { padding: 2px 4px; gap: 0; }
    .controls button { padding-inline: 8px; }
  }
  @media (max-width: 660px) {
    .top :global(.brand span), .invite span, .sample span, .hold span, .chat-toggle span { display: none; }
    .top { gap: 4px; }
    .invite, .sample { padding: 0; }
    .portrait { background: none; width: auto; }
    .person { max-width: 108px; }
    .controls .transport { margin-right: 0; }
    .controls button { padding-inline: 6px; }
    .source input::placeholder { font-size: .875rem; }
  }
  @media (max-width: 365px) {
    .controls button span { display: none; }
    .controls button { padding: 0; }
  }
  @media (max-width: 960px) and (orientation: portrait) {
    :global(html[data-keyboard]) .room:has(.chat-dock:focus-within) {
      position: fixed; top: var(--vvt, 0px); left: 0; padding-bottom: 4px;
    }
    :global(html[data-keyboard]) .theater:not([data-full=true]):has(.chat-dock:focus-within) {
      min-height: 0;
      grid-template-rows: auto minmax(60px, 1fr); gap: 4px;
    }
    :global(html[data-keyboard]) .chat-dock:focus-within { min-height: 60px; }
    :global(html[data-keyboard]) .theater:has(.chat-dock:focus-within) .controls { display: none; }
    /* Reserve the composer first. A tall keyboard may reduce the available
       picture height, but the top edge of the player stays in place. */
    :global(html[data-keyboard]) .theater:not([data-full=true]):has(.chat-dock:focus-within) .screen {
      max-height: calc(var(--vvh) - var(--safe-top) - 134px);
    }
    :global(html[data-keyboard]) .screen :global(.stage),
    :global(html[data-keyboard]) .screen :global(.picture) { min-height: 0; }
    :global(html[data-keyboard]) .screen :global(.player-note) { max-height: 30%; overflow: auto; }
  }

  /* Keep the player and companion chat in a single fullscreen element. */
  .theater[data-full=true] {
    position: fixed; inset: var(--vvt, 0px) 0 auto; z-index: 50;
    width: 100%; height: var(--vvh, 100dvh);
    padding: var(--safe-top) var(--safe-right) var(--safe-bottom) var(--safe-left);
    background: #000; gap: 0; grid-template-rows: minmax(0, 1fr);
  }
  :global(body:has([data-full=true])) { overflow: hidden; }
  [data-full=true] .source { display: none; }
  [data-full=true] .screen { gap: 0; }
  [data-full=true] .controls { border-radius: 0; background: #080808; }
  [data-full=true] :global(.stage) { flex: 1; min-height: 0; align-items: stretch; }
  [data-full=true] :global(.picture) { flex: 1; aspect-ratio: auto; min-height: 0; border: 0; border-radius: 0; }
  [data-full=true] :global(.chat) { border-radius: 0; }
  [data-full=true] :global(.player-note) { overflow-y: auto; max-height: 42%; }
  [data-full=true] :global(.player-note.side) { max-height: 100%; }
  @media (max-width: 960px) and (orientation: portrait) {
    [data-full=true][data-chat=true] { grid-template-rows: minmax(0, 1fr) minmax(170px, 50%); }
    [data-full=true] .chat-dock { min-height: 0; }
  }
  [data-overlay=true] { grid-template-columns: minmax(0, 1fr); }
  [data-overlay=true] .controls {
    position: absolute; top: 0; left: 0; right: 0; z-index: 12;
    background: #08080be8; padding-block: 0;
  }
  /* Follow the visible area during a pinch or pan. Only the controls need side insets. */
  .theater[data-overlay=true][data-source=youtube] {
    left: var(--vvl, 0px);
    right: auto;
    width: var(--vvw, 100%);
    padding-inline: 0;
  }
  [data-overlay=true][data-source=youtube] .controls {
    left: var(--safe-left); right: var(--safe-right);
  }
  [data-overlay=true][data-source=youtube] :global(.waiting),
  [data-overlay=true][data-source=youtube] :global(.player-note) {
    margin-inline: var(--safe-left) var(--safe-right);
    max-width: calc(100% - var(--safe-left) - var(--safe-right));
  }
  [data-overlay=true][data-chat=true] .controls { display: none; }
  [data-overlay=true][data-source=external] .controls { position: static; }
  [data-full=true][data-source=external] :global(.external-notice) { padding-inline: 10px; }
  [data-full=true][data-source=external] :global(.external-notice p) { display: none; }
  [data-overlay=true] .chat-dock {
    position: absolute; right: var(--safe-right); top: var(--safe-top); bottom: var(--safe-bottom);
    width: min(345px, 55%); z-index: 21; min-height: 0;
  }
  [data-overlay=true] :global(.chat) { background: #19181cd9; }
  [data-overlay=true] .controls .hold span { display: none; }
  [data-overlay=true] :global(.waiting) { top: 48px; }
  [data-overlay=true] :global(.player-note.side) { padding-top: 52px; }
</style>
