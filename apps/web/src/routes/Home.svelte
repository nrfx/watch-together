<script lang="ts">
  import { Film, Lock, Users, ArrowRight } from '@lucide/svelte';
  import { createRoom } from '../lib/api';
  import { AVATAR_CHOICES, loadProfile, saveProfile } from '../lib/profile';

  type Props = {
    onEnterRoom: (roomId: string) => void;
  };

  let { onEnterRoom }: Props = $props();

  const initialProfile = loadProfile();
  let name = $state(initialProfile.name);
  let avatar = $state(initialProfile.avatar);
  let password = $state('');
  let maxParticipants = $state(2);
  let joinInput = $state('');
  let creating = $state(false);
  let error = $state('');

  function persistProfile(): void {
    const cleanName = name.trim() || 'Зритель';
    saveProfile({
      clientId: initialProfile.clientId,
      name: cleanName,
      avatar,
    });
  }

  function parseRoomInput(raw: string): string | null {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    try {
      const url = new URL(trimmed);
      const match = /^\/r\/([A-Za-z0-9_-]+)\/?$/.exec(url.pathname);
      return match ? (match[1] ?? null) : null;
    } catch {
      const match = /^(?:\/r\/)?([A-Za-z0-9_-]{16,64})\/?$/.exec(trimmed);
      return match ? (match[1] ?? null) : null;
    }
  }

  async function handleCreate(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    error = '';
    persistProfile();
    creating = true;
    const trimmedPwd = password.trim();
    const res = await createRoom({
      password: trimmedPwd || undefined,
      maxParticipants,
    });
    creating = false;
    if (!res.ok) {
      error = res.error;
      return;
    }
    if (trimmedPwd) {
      try {
        sessionStorage.setItem(`wt_room_pwd_${res.data.roomId}`, trimmedPwd);
      } catch {
        // Ignore sessionStorage failures.
      }
    }
    onEnterRoom(res.data.roomId);
  }

  function handleJoin(event: SubmitEvent): void {
    event.preventDefault();
    error = '';
    const parsed = parseRoomInput(joinInput);
    if (!parsed) {
      error = 'Вставьте ссылку вида /r/... или код комнаты (от 16 символов).';
      return;
    }
    persistProfile();
    onEnterRoom(parsed);
  }
</script>

<main class="mx-auto flex min-h-dvh w-full max-w-3xl flex-col justify-center px-4 py-8 sm:px-6">
  <header class="mb-8 flex items-center gap-3">
    <div class="flex h-11 w-11 items-center justify-center rounded-xl bg-accent/15 text-accent">
      <Film size={22} />
    </div>
    <div>
      <h1 class="text-2xl font-semibold tracking-tight text-ink">Смотрим вместе</h1>
      <p class="text-sm text-muted">Синхронный просмотр видео вдвоём (этап 1: HTML5 / HLS)</p>
    </div>
  </header>

  <section class="mb-6 rounded-2xl border border-border bg-surface p-5">
    <h2 class="mb-3 text-base font-medium text-ink">Ваш профиль</h2>
    <div class="flex flex-col gap-4 sm:flex-row sm:items-center">
      <div class="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Аватар">
        {#each AVATAR_CHOICES as emoji}
          <button
            type="button"
            onclick={() => {
              avatar = emoji;
              persistProfile();
            }}
            class="flex h-11 w-11 items-center justify-center rounded-xl border text-xl transition-colors {avatar === emoji
              ? 'border-accent bg-accent/20'
              : 'border-border bg-surface-2 hover:border-muted'}"
            aria-label={`Выбрать аватар ${emoji}`}
            aria-checked={avatar === emoji}
            role="radio"
          >
            {emoji}
          </button>
        {/each}
      </div>
      <label class="flex flex-1 flex-col gap-1 text-sm text-muted">
        Имя
        <input
          type="text"
          maxlength="32"
          bind:value={name}
          onblur={persistProfile}
          placeholder="Как вас называть?"
          data-testid="profile-name"
          class="min-h-11 rounded-xl border border-border bg-bg px-3 text-ink outline-none focus:border-accent"
        />
      </label>
    </div>
  </section>

  <div class="grid gap-5 md:grid-cols-2">
    <form
      onsubmit={handleCreate}
      class="flex flex-col gap-4 rounded-2xl border border-border bg-surface p-5"
    >
      <h2 class="text-base font-medium text-ink">Создать комнату</h2>

      <label class="flex flex-col gap-1 text-sm text-muted">
        <span class="flex items-center gap-1.5"><Lock size={14} /> Пароль (необязательно)</span>
        <input
          type="password"
          maxlength="128"
          bind:value={password}
          placeholder="Без пароля"
          data-testid="create-password"
          class="min-h-11 rounded-xl border border-border bg-bg px-3 text-ink outline-none focus:border-accent"
        />
      </label>

      <label class="flex flex-col gap-1 text-sm text-muted">
        <span class="flex items-center gap-1.5"><Users size={14} /> Максимум участников</span>
        <input
          type="number"
          min="2"
          max="10"
          bind:value={maxParticipants}
          data-testid="create-max-participants"
          class="min-h-11 rounded-xl border border-border bg-bg px-3 text-ink tabular-nums outline-none focus:border-accent"
        />
      </label>

      <button
        type="submit"
        disabled={creating}
        data-testid="create-room-btn"
        class="mt-auto min-h-11 rounded-xl bg-accent px-4 font-medium text-bg transition-colors hover:bg-accent-hover disabled:opacity-60"
      >
        {creating ? 'Создаём…' : 'Создать комнату'}
      </button>
    </form>

    <form
      onsubmit={handleJoin}
      class="flex flex-col gap-4 rounded-2xl border border-border bg-surface p-5"
    >
      <h2 class="text-base font-medium text-ink">Войти по ссылке</h2>
      <label class="flex flex-col gap-1 text-sm text-muted">
        Ссылка или код комнаты
        <input
          type="text"
          bind:value={joinInput}
          placeholder="http://.../r/..."
          data-testid="join-input"
          class="min-h-11 rounded-xl border border-border bg-bg px-3 text-ink outline-none focus:border-accent"
        />
      </label>

      <button
        type="submit"
        data-testid="join-room-btn"
        class="mt-auto flex min-h-11 items-center justify-center gap-2 rounded-xl border border-border bg-surface-2 px-4 font-medium text-ink transition-colors hover:border-accent"
      >
        Войти
        <ArrowRight size={16} />
      </button>
    </form>
  </div>

  {#if error}
    <p
      role="alert"
      data-testid="home-error"
      class="mt-5 rounded-xl border border-danger/50 bg-danger/10 px-4 py-3 text-sm text-danger"
    >
      {error}
    </p>
  {/if}
</main>
