<script lang="ts">
  import { ArrowRight, ChevronDown, CircleHelp, Download, Eye, EyeOff, Link2, LockKeyhole,
    Minus, Plus, X } from '@lucide/svelte';
  import Brand from '../components/Brand.svelte';
  import { install } from '../lib/mobile/install.svelte';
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
  let joining = $state(false);
  let reveal = $state(false);
  let dialog: HTMLDialogElement;
  let info = $state<'help' | 'install' | 'avatars'>('help');

  function show(view: typeof info) {
    info = view;
    dialog.showModal();
  }

  function changeMode(join: boolean) {
    joining = join;
    error = '';
  }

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
    if (creating) return;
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

  async function handleInstall() {
    const event = install.prompt;
    if (!event) return show('install');
    install.prompt = null;
    try {
      await event.prompt();
    } catch {
      show('install');
    }
  }
</script>

<main class="lobby">
  <header>
    <Brand />
    <div class="flex items-center gap-1 sm:gap-4">
      <button class="tool" aria-label="Как смотреть вместе" onclick={() => show('help')}>
        <CircleHelp size={18}/><span>Как это работает?</span>
      </button>
      {#if !install.standalone}
        <button class="quiet" aria-label="Установить приложение" onclick={handleInstall}>
          <Download size={18}/><span>Установить</span>
        </button>
      {/if}
    </div>
  </header>

  <div class="scene">
    <img class="art" src="/movie-night.webp" width="1402" height="1122" fetchpriority="high"
      alt="Два кота с попкорном под одним пледом в кинозале" />
    <div class="booking">
      <h1>Кино на <span>двоих</span></h1>
      <p class="intro">Смотрите видео синхронно и общайтесь в чате, даже если вы далеко друг от друга.</p>

      <div class="modes" role="group" aria-label="Режим входа">
        <button aria-pressed={!joining} onclick={() => changeMode(false)} disabled={creating}>Новая комната</button>
        <button aria-pressed={joining} data-testid="join-mode" onclick={() => changeMode(true)} disabled={creating}>
          <Link2 size={17}/> Войти по ссылке
        </button>
      </div>
      <form onsubmit={joining ? handleJoin : handleCreate}>
        <label for="profile">Ваше имя</label>
        <div class="field profile">
          <button type="button" class="avatar" aria-label="Сменить аватар" onclick={() => show('avatars')}>
            {avatar} <ChevronDown size={16}/>
          </button>
          <input id="profile" type="text" maxlength="32" autocomplete="nickname" bind:value={name}
            onblur={persistProfile} placeholder="Как вас называть?" data-testid="profile-name" />
        </div>

        {#if joining}
          <label for="invite">Ссылка или код комнаты</label>
          <div class="field gap-3 px-4">
            <Link2 size={18} />
            <input id="invite" type="text" autocapitalize="off" spellcheck="false" bind:value={joinInput}
              placeholder="Вставьте приглашение" data-testid="join-input" />
          </div>
          <button class="action submit" type="submit" data-testid="join-room-btn">
            Войти в комнату <ArrowRight size={20}/>
          </button>
        {:else}
          <div class="settings">
            <div class="min-w-0">
              <label for="password">Пароль <span class="optional">по желанию</span></label>
              <div class="field gap-2 pl-3 pr-1">
                <LockKeyhole size={17}/>
                <input id="password" type={reveal ? 'text' : 'password'} maxlength="128" autocomplete="new-password"
                  bind:value={password} placeholder="Без пароля" data-testid="create-password"/>
                {#if password}
                  <button type="button" class="tool" aria-label={reveal ? 'Скрыть пароль' : 'Показать пароль'}
                    onclick={() => reveal = !reveal}>
                    {#if reveal}<EyeOff size={17}/>{:else}<Eye size={17}/>{/if}
                  </button>
                {/if}
              </div>
            </div>
            <div>
              <label for="seats">Участников</label>
              <div class="field seats">
                <button type="button" aria-label="Уменьшить число участников" class="tool"
                  disabled={maxParticipants <= 2} onclick={() => maxParticipants--}><Minus size={17}/></button>
                <input id="seats" type="number" min="2" max="10" required bind:value={maxParticipants}
                  data-testid="create-max-participants" />
                <button type="button" aria-label="Увеличить число участников" class="tool"
                  disabled={maxParticipants >= 10} onclick={() => maxParticipants++}><Plus size={17}/></button>
              </div>
            </div>
          </div>
          <button class="action submit" type="submit" disabled={creating} data-testid="create-room-btn">
            {creating ? 'Создаём…' : 'Создать комнату'} <ArrowRight size={20}/>
          </button>
        {/if}
        {#if error}
          <p role="alert" data-testid="home-error" class="mt-3 text-sm text-danger">{error}</p>
        {/if}
      </form>
    </div>
  </div>

  <dialog bind:this={dialog} aria-labelledby="info-heading">
    <div class="mb-3 flex items-center justify-between gap-3">
      <h2 id="info-heading" class="font-semibold">
        {info === 'avatars' ? 'Выберите аватар' : info === 'help' ? 'Как смотреть вместе' : 'Установка приложения'}
      </h2>
      <button class="tool" aria-label="Закрыть" onclick={() => dialog.close()}><X size={20}/></button>
    </div>
    {#if info === 'avatars'}
      <div class="grid grid-cols-5 gap-y-2">
        {#each AVATAR_CHOICES as emoji}
          <button class="choice" aria-label={'Выбрать аватар ' + emoji} aria-pressed={avatar === emoji}
            onclick={() => { avatar = emoji; persistProfile(); dialog.close(); }}>{emoji}</button>
        {/each}
      </div>
    {:else if info === 'help'}
      <ol class="list-decimal space-y-3 pl-5 text-muted">
        <li>Создайте комнату. Скопируйте ссылку и отправьте её друзьям. Если задали пароль, сообщите его отдельно.</li>
        <li>Вставьте ссылку на YouTube, VK Видео, Rutube или видео в формате MP4, WebM или HLS.</li>
        <li>Пусть каждый нажмёт «Присоединиться к просмотру». Включайте видео, ставьте на паузу и перематывайте вместе.</li>
      </ol>
    {:else}
      <div class="space-y-3 text-muted">
        {#if !window.isSecureContext}
          <p class="text-accent">Для установки откройте сайт по HTTPS.</p>
        {/if}
        <p><strong class="text-ink">На iPhone</strong> откройте сайт в Safari. Нажмите «Поделиться» и выберите «На экран Домой».</p>
        <p><strong class="text-ink">На Android и компьютере</strong> откройте меню Chrome или Edge и выберите «Установить приложение», если этот пункт доступен.</p>
        <p class="text-sm">Для совместного просмотра и чата нужен интернет.</p>
      </div>
    {/if}
  </dialog>
</main>

<style>
  .lobby {
    min-height: 100dvh;
    display: flex;
    flex-direction: column;
    padding: calc(var(--safe-top) + 1.65rem) max(var(--safe-right), 5vw) max(var(--safe-bottom), 1.5rem) max(var(--safe-left), 5vw);
  }
  header { display: flex; align-items: center; justify-content: space-between; max-width: 1376px; width: 100%; margin: 0 auto; }
  .scene {
    display: grid;
    grid-template-columns: minmax(0, 42%) 1fr;
    align-items: center;
    width: 100%;
    max-width: 1240px;
    margin: auto;
    padding: 3.25rem 0 5.5rem;
  }
  .booking { grid-area: 1 / 1; width: min(100%, 460px); margin-inline: auto; }
  .art { grid-area: 1 / 2; width: 100%; margin-left: 3%;
    mask-image: linear-gradient(to right, transparent, black 4% 96%, transparent), linear-gradient(transparent, black 4% 96%, transparent);
    mask-composite: intersect;
  }
  h1 { font-size: clamp(2.4rem, 5.15vw, 4.45rem); font-weight: 720; letter-spacing: -.06em; line-height: 1.08; }
  h1 span { color: var(--color-accent); }
  .intro { font-size: 1rem; line-height: 1.55; max-width: 26rem; color: var(--color-muted); margin: 1rem 0 2.2rem; }
  .modes { display: flex; border-bottom: 1px solid var(--color-border); margin-bottom: 1.5rem; }
  .modes button {
    display: flex; align-items: center; justify-content: center; gap: .45rem;
    flex: 1; min-height: 48px; margin-bottom: -1px; border-bottom: 2px solid transparent;
    font-weight: 550; font-size: .875rem; color: var(--color-muted);
  }
  .modes button:hover { color: var(--color-ink); }
  .modes button[aria-pressed=true] { color: var(--color-accent); border-color: currentColor; }
  label { display: block; font-size: .875rem; margin-bottom: .45rem; font-weight: 520; }
  .optional { color: var(--color-muted); margin-left: .25rem; font-weight: 400; font-size: .8125rem; }
  .avatar { display: flex; align-items: center; gap: .45rem; padding: 0 .85rem; font-size: 1.35rem; }
  .avatar:hover, .avatar:focus-visible { color: var(--color-accent); }
  .choice { font-size: 1.6rem; border-radius: .75rem; }
  .choice[aria-pressed=true], .choice:hover { background: var(--color-border); }
  .profile { margin-bottom: 1.15rem; padding-right: 1rem; }
  .profile::before { content: ""; height: 24px; width: 1px; background: var(--color-border); order: 1; }
  .profile input { order: 2; padding-left: 1rem; }
  .settings { display: grid; grid-template-columns: minmax(0, 1fr) 134px; gap: 1rem; }
  .seats .tool { padding: 0; }
  .seats input { appearance: textfield; text-align: center; }
  .seats input::-webkit-inner-spin-button, .seats input::-webkit-outer-spin-button { appearance: none; }
  .submit { margin-top: 1.7rem; width: 100%; min-height: 56px; font-size: 1rem; gap: .8rem; }
  @media (max-width: 860px) {
    .scene { display: flex; flex-direction: column; padding: 1rem 0; gap: .75rem; }
    .art { width: min(68%, 34dvh, 300px); margin: 0; }
    .intro, h1 { text-align: center; }
    .intro { margin: .65rem auto 1rem; font-size: .875rem; }
    .lobby { padding: calc(var(--safe-top) + .85rem) max(1rem, var(--safe-right)) calc(var(--safe-bottom) + .75rem) max(1rem, var(--safe-left)); }
    .modes { margin-bottom: 1rem; }
    .submit { margin-top: 1.2rem; }
    .profile { margin-bottom: .85rem; }
    .settings { gap: .75rem; grid-template-columns: minmax(0, 1fr) 134px; }
  }
  @media (max-width: 630px) {
    header button span { display: none; }
    header .quiet { padding-inline: .75rem; }
    .art { width: min(66%, 30svh); }
  }
  @media (max-width: 360px) {
    .optional { display: none; }
    .modes button { font-size: .8125rem; gap: .25rem; }
    dialog { padding: .8rem; }
  }
  @media (max-height: 500px) and (orientation: landscape) {
    .art { display: none; }
    .scene { display: block; padding-block: 1rem; }
    .intro { margin-block: .4rem; }
    h1 { font-size: 2rem; }
  }
</style>
