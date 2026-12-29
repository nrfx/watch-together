<script lang="ts">
  import { onDestroy } from 'svelte';
  import {
    Activity,
    Check,
    ChevronDown,
    ChevronUp,
    Copy,
    Download,
    Trash2,
  } from '@lucide/svelte';
  import type {
    DiagnosticMilestone,
    DiagnosticMilestones,
    SyncDiagnostics,
  } from '../lib/diagnostics/syncDiagnostics';

  type Props = {
    diagnostics: SyncDiagnostics;
  };

  let { diagnostics }: Props = $props();

  let expanded = $state(false);
  let showRawJson = $state(false);
  let rawJsonText = $state('');
  let copyMessage = $state('');
  let copyError = $state(false);
  let copyResetTimer: ReturnType<typeof setTimeout> | null = null;
  let tick = $state(0);

  let snapshot = $derived.by(() => {
    void tick;
    return diagnostics.getLiveSnapshot();
  });

  // Refresh panel snapshot at a lightweight 500ms cadence aligned with the sampler.
  const refreshTimer = setInterval(() => {
    tick += 1;
  }, 500);

  onDestroy(() => {
    clearInterval(refreshTimer);
    if (copyResetTimer !== null) {
      clearTimeout(copyResetTimer);
    }
  });

  function formatNum(value: number | null | undefined, digits = 2): string {
    if (value === null || value === undefined || !Number.isFinite(value)) return '—';
    return value.toFixed(digits);
  }

  function formatBool(value: boolean | null | undefined): string {
    if (value === null || value === undefined) return '—';
    return value ? 'да' : 'нет';
  }

  function setCopyStatus(message: string, isError = false): void {
    copyMessage = message;
    copyError = isError;
    if (copyResetTimer !== null) {
      clearTimeout(copyResetTimer);
    }
    copyResetTimer = setTimeout(() => {
      copyMessage = '';
      copyError = false;
    }, 4_000);
  }

  function legacyCopySync(text: string): boolean {
    if (typeof document === 'undefined') return false;
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.top = '0';
    textarea.style.left = '-9999px';
    textarea.style.opacity = '0';
    textarea.style.fontSize = '16px';
    document.body.appendChild(textarea);

    try {
      textarea.focus({ preventScroll: true });
    } catch {
      textarea.focus();
    }
    textarea.select();
    textarea.setSelectionRange(0, text.length);

    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    } finally {
      document.body.removeChild(textarea);
    }
    return ok;
  }

  function handleCopyJson(): void {
    const json = diagnostics.exportJson(false);
    const sizeKb = Math.max(1, Math.round(new Blob([json]).size / 1024));
    if (showRawJson) {
      rawJsonText = json;
    }

    const canUseAsyncClipboard =
      typeof window !== 'undefined' &&
      window.isSecureContext &&
      typeof navigator !== 'undefined' &&
      Boolean(navigator.clipboard?.writeText);

    // On plain LAN HTTP (e.g. iPhone Safari), navigator.clipboard is unavailable; run execCommand synchronously in click gesture.
    if (!canUseAsyncClipboard) {
      const ok = legacyCopySync(json);
      if (ok) {
        setCopyStatus(`Скопировано (${sizeKb} КБ)`);
      } else {
        expanded = true;
        showRawJson = true;
        rawJsonText = json;
        setCopyStatus('Автокопирование недоступно — нажмите «Скачать JSON» или скопируйте из поля ниже.', true);
      }
      return;
    }

    void navigator.clipboard.writeText(json).then(
      () => {
        setCopyStatus(`Скопировано (${sizeKb} КБ)`);
      },
      () => {
        const ok = legacyCopySync(json);
        if (ok) {
          setCopyStatus(`Скопировано (${sizeKb} КБ)`);
        } else {
          expanded = true;
          showRawJson = true;
          rawJsonText = json;
          setCopyStatus('Не удалось скопировать — нажмите «Скачать JSON» или скопируйте из поля ниже.', true);
        }
      },
    );
  }

  function handleDownloadJson(): void {
    const json = diagnostics.exportJson(false);
    const report = diagnostics.exportReport();
    const stamp = new Date(report.exportedAtDateMs)
      .toISOString()
      .replaceAll(':', '-')
      .replaceAll('.', '-');
    const filename = `sync-diag-${report.session.roomId}-${stamp}.json`;
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 1_000);
  }

  function handleToggleRawJson(): void {
    showRawJson = !showRawJson;
    if (showRawJson) {
      rawJsonText = diagnostics.exportJson(false);
    }
  }

  function handleClear(): void {
    diagnostics.clearBuffers();
    tick += 1;
    if (showRawJson) {
      rawJsonText = diagnostics.exportJson(false);
    }
  }

  const milestoneRows: Array<{ key: keyof DiagnosticMilestones; label: string }> = [
    { key: 'sessionStarted', label: 'Старт сессии' },
    { key: 'firstSocketConnect', label: 'Первое подключение сокета' },
    { key: 'firstRoomJoinAck', label: 'Ответ room:join' },
    { key: 'firstClockSyncCompleted', label: 'Завершение ClockSync' },
    { key: 'firstRoomStateReceived', label: 'Первое состояние комнаты' },
    { key: 'firstRoomStateWithSource', label: 'Состояние с видео' },
    { key: 'controllerCreated', label: 'Создание SyncController' },
    { key: 'joinedPlaybackClicked', label: 'Клик «Присоединиться»' },
    { key: 'firstPlayCommandApplied', label: 'Первая команда play()' },
    { key: 'firstPlayingEvent', label: 'Событие playing' },
    { key: 'firstVideoAdvance', label: 'Фактический старт кадров' },
  ];

  function formatMilestoneDetails(milestone: DiagnosticMilestone | null): string {
    if (!milestone) return 'ожидание';
    const parts: string[] = [];
    if (milestone.offsetMs !== null) {
      parts.push(`offset=${milestone.offsetMs}мс`);
    }
    if (milestone.minRttMs !== null) {
      parts.push(`minRtt=${milestone.minRttMs}мс`);
    }
    if (milestone.details) {
      for (const [key, value] of Object.entries(milestone.details)) {
        if (value === null || value === undefined) continue;
        parts.push(`${key}=${String(value)}`);
      }
    }
    return parts.join(', ');
  }

  let sample = $derived(snapshot.lastSample);
  let totalDropped = $derived(snapshot.samplesDropped + snapshot.eventsDropped);
  let milestoneEntries = $derived(
    milestoneRows.map((row) => ({ ...row, m: snapshot.milestones[row.key] })),
  );
</script>

<section
  data-testid="sync-diagnostics-panel"
  class="flex flex-col gap-3 rounded-2xl border border-accent/40 bg-surface px-4 py-3 text-xs text-ink"
>
  <div class="flex flex-wrap items-center justify-between gap-2">
    <div class="flex flex-wrap items-center gap-2">
      <span class="inline-flex items-center gap-1.5 rounded-lg bg-accent/15 px-2.5 py-1 font-medium text-accent">
        <Activity size={14} />
        Диагностика синхронизации (?debug=1)
      </span>
      <span class="text-muted tabular-nums">
        сэмплы: {snapshot.samplesCount} · события: {snapshot.eventsCount}
      </span>
      {#if totalDropped > 0}
        <span class="rounded-md bg-danger/15 px-2 py-0.5 text-danger tabular-nums">
          вытеснено: {totalDropped}
        </span>
      {/if}
    </div>

    <div class="flex flex-wrap items-center gap-2">
      <button
        type="button"
        onclick={handleCopyJson}
        data-testid="diag-copy-json-btn"
        class="flex min-h-11 items-center gap-1.5 rounded-xl bg-accent px-3 text-xs font-medium text-bg transition-colors hover:bg-accent-hover"
      >
        {#if copyMessage && !copyError}
          <Check size={14} />
        {:else}
          <Copy size={14} />
        {/if}
        Скопировать JSON
      </button>
      <button
        type="button"
        onclick={handleDownloadJson}
        data-testid="diag-download-json-btn"
        class="flex min-h-11 items-center gap-1.5 rounded-xl border border-border bg-surface-2 px-3 text-xs font-medium text-ink transition-colors hover:border-accent"
      >
        <Download size={14} />
        Скачать JSON
      </button>
      <button
        type="button"
        onclick={() => {
          expanded = !expanded;
        }}
        data-testid="diag-toggle-details-btn"
        class="flex min-h-11 items-center gap-1 rounded-xl border border-border bg-surface-2 px-3 text-xs font-medium text-ink transition-colors hover:border-accent"
      >
        {#if expanded}
          <ChevronUp size={14} />
          Свернуть
        {:else}
          <ChevronDown size={14} />
          Подробнее
        {/if}
      </button>
    </div>
  </div>

  {#if copyMessage}
    <p
      role="status"
      data-testid="diag-copy-status"
      class="text-xs {copyError ? 'text-danger' : 'text-ok'}"
    >
      {copyMessage}
    </p>
  {/if}

  <div class="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-6 tabular-nums">
    <div class="rounded-xl border border-border bg-bg px-2.5 py-2">
      <div class="text-[11px] text-muted">targetSec / actualSec</div>
      <div class="mt-0.5 font-medium">{formatNum(sample?.targetSec, 3)} / {formatNum(sample?.actualSec, 3)} с</div>
    </div>
    <div class="rounded-xl border border-border bg-bg px-2.5 py-2">
      <div class="text-[11px] text-muted">driftSec (цель − факт)</div>
      <div class="mt-0.5 font-medium">{formatNum(sample?.driftSec, 3)} с</div>
    </div>
    <div class="rounded-xl border border-border bg-bg px-2.5 py-2" data-testid="diag-lead-tile">
      <div class="text-[11px] text-muted">lead (медиана)</div>
      <div class="mt-0.5 font-medium text-accent">
        {sample?.leadSec !== null && sample?.leadSec !== undefined
          ? `${formatNum(sample.leadSec, 3)} с (${sample.leadSamplesCount})`
          : 'не измерен'}
      </div>
    </div>
    <div class="rounded-xl border border-border bg-bg px-2.5 py-2">
      <div class="text-[11px] text-muted">requestedRate</div>
      <div class="mt-0.5 font-medium">{formatNum(sample?.requestedRate, 3)}x</div>
    </div>
    <div class="rounded-xl border border-border bg-bg px-2.5 py-2">
      <div class="text-[11px] text-muted">video.playbackRate</div>
      <div class="mt-0.5 font-medium">
        {formatNum(sample?.videoPlaybackRate, 3)}x
        <span class="text-muted">(def {formatNum(sample?.videoDefaultPlaybackRate, 2)})</span>
      </div>
    </div>
    <div class="rounded-xl border border-border bg-bg px-2.5 py-2">
      <div class="text-[11px] text-muted">effectiveRate (3–5 с)</div>
      <div class="mt-0.5 font-medium text-accent">
        {sample?.effectiveRateEstimate !== null && sample?.effectiveRateEstimate !== undefined
          ? `${formatNum(sample.effectiveRateEstimate, 4)}x`
          : 'сбор окна…'}
      </div>
    </div>
    <div class="rounded-xl border border-border bg-bg px-2.5 py-2">
      <div class="text-[11px] text-muted">RTT (min / тек.)</div>
      <div class="mt-0.5 font-medium">{formatNum(sample?.minRttMs, 1)} / {formatNum(sample?.currentRttMs, 1)} мс</div>
    </div>
    <div class="rounded-xl border border-border bg-bg px-2.5 py-2">
      <div class="text-[11px] text-muted">offsetMs</div>
      <div class="mt-0.5 font-medium">{formatNum(sample?.offsetMs, 1)} мс</div>
    </div>
    <div class="rounded-xl border border-border bg-bg px-2.5 py-2">
      <div class="text-[11px] text-muted">serverNowMs</div>
      <div class="mt-0.5 font-medium">{sample?.serverNowMs !== null && sample?.serverNowMs !== undefined ? Math.round(sample.serverNowMs) : '—'}</div>
    </div>
    <div class="rounded-xl border border-border bg-bg px-2.5 py-2">
      <div class="text-[11px] text-muted">readyState / networkState</div>
      <div class="mt-0.5 font-medium">{sample?.readyState ?? '—'} / {sample?.networkState ?? '—'}</div>
    </div>
    <div class="rounded-xl border border-border bg-bg px-2.5 py-2">
      <div class="text-[11px] text-muted">paused / seeking</div>
      <div class="mt-0.5 font-medium">{formatBool(sample?.paused)} / {formatBool(sample?.seeking)}</div>
    </div>
    <div class="rounded-xl border border-border bg-bg px-2.5 py-2">
      <div class="text-[11px] text-muted">buffering (адаптер / отчёт)</div>
      <div class="mt-0.5 font-medium">{formatBool(sample?.buffering)} / {formatBool(sample?.reportedBuffering)}</div>
    </div>
    <div class="rounded-xl border border-border bg-bg px-2.5 py-2">
      <div class="text-[11px] text-muted">visibilityState</div>
      <div class="mt-0.5 font-medium">{sample?.visibilityState ?? '—'}</div>
    </div>
  </div>

  {#if expanded}
    <div class="flex flex-col gap-3 border-t border-border pt-3">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <span class="font-medium text-ink">Ключевые этапы запуска (perfNowMs)</span>
        <div class="flex flex-wrap gap-2">
          <button
            type="button"
            onclick={handleToggleRawJson}
            data-testid="diag-toggle-raw-json-btn"
            class="min-h-11 rounded-xl border border-border bg-surface-2 px-3 text-xs font-medium text-ink hover:border-accent"
          >
            {showRawJson ? 'Скрыть JSON' : 'Показать JSON'}
          </button>
          <button
            type="button"
            onclick={handleClear}
            data-testid="diag-clear-btn"
            class="flex min-h-11 items-center gap-1.5 rounded-xl border border-border bg-surface-2 px-3 text-xs font-medium text-ink hover:border-danger hover:text-danger"
          >
            <Trash2 size={14} />
            Очистить буфер
          </button>
        </div>
      </div>

      <div class="grid gap-1.5 sm:grid-cols-2">
        {#each milestoneEntries as row (row.key)}
          <div class="rounded-lg border border-border bg-bg px-2.5 py-1.5 tabular-nums">
            <div class="flex items-center justify-between gap-2">
              <span class="text-muted">{row.label}</span>
              <span class="font-medium {row.m ? 'text-ok' : 'text-muted'}">
                {row.m ? `${row.m.perfNowMs.toFixed(0)} мс` : '—'}
              </span>
            </div>
            <div class="mt-0.5 break-all text-[11px] text-muted">
              {formatMilestoneDetails(row.m)}
            </div>
          </div>
        {/each}
      </div>

      {#if showRawJson}
        <textarea
          readonly
          value={rawJsonText}
          data-testid="diag-raw-json"
          aria-label="JSON-лог диагностики"
          class="h-48 w-full rounded-xl border border-border bg-bg p-2 font-mono text-[11px] text-ink"
        ></textarea>
      {/if}

      <div class="flex flex-col gap-1.5">
        <span class="font-medium text-ink">Последние события (15)</span>
        <div class="max-h-56 overflow-auto rounded-xl border border-border bg-bg p-2 font-mono text-[11px] tabular-nums">
          {#if snapshot.recentEvents.length === 0}
            <p class="text-muted">Событий пока нет.</p>
          {:else}
            {#each snapshot.recentEvents as evt, i (`${i}-${evt.perfNowMs}-${evt.type}`)}
              <div class="border-b border-border/50 py-1 last:border-b-0">
                <span class="text-muted">{evt.perfNowMs.toFixed(0)}мс</span>
                <span class="ml-2 text-accent">{evt.type}</span>
                <span class="ml-2 text-muted">
                  t={formatNum(evt.snapshot.actualSec, 2)}
                  d={formatNum(evt.snapshot.driftSec, 2)}
                  req={formatNum(evt.snapshot.requestedRate, 2)}
                  dom={formatNum(evt.snapshot.videoPlaybackRate, 2)}
                  rs={evt.snapshot.readyState ?? '—'}
                </span>
                {#if evt.data}
                  <span class="ml-2 break-all text-ink/80">{JSON.stringify(evt.data)}</span>
                {/if}
              </div>
            {/each}
          {/if}
        </div>
      </div>
    </div>
  {/if}
</section>
