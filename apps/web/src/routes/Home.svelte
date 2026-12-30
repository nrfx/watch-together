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
  <img class="art" src="/movie-night.webp" width="1672" height="941" fetchpriority="high"
    alt="Два кота под пледом смотрят кино на крыше под звёздным небом" />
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

  <div class="booking">
    <h1>Кино <em>на двоих</em></h1>
    <p class="intro">Смотрите кино синхронно и обсуждайте любимые моменты в чате.</p>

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
          <span class="avatar-disc self">{avatar}</span> <ChevronDown size={16}/>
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
    position: relative; isolation: isolate;
    min-height: 100dvh;
    display: flex;
    flex-direction: column;
    padding: calc(var(--safe-top) + 1.65rem) max(var(--safe-right), 4vw) max(var(--safe-bottom), 1.5rem) max(var(--safe-left), 5vw);
  }
  .art, .lobby::before { position: absolute; inset: 0; width: 100%; height: 100%; z-index: -1; }
  .art { object-fit: cover; object-position: left center; z-index: -2; }
  .lobby::before {
    content: "";
    background: linear-gradient(#061226cc, transparent 19%),
      linear-gradient(90deg, #061226f5, #061226cf 30%, #06122608 55%);
  }
  header { display: flex; align-items: center; justify-content: space-between; }
  header .quiet { background: #16203ad9; border: 1px solid #ffffff40; border-radius: 2rem; }
  header .tool { color: var(--color-ink); text-shadow: 0 1px 5px var(--color-bg); }
  header button { font-size: 1rem; font-weight: 500; }
  .booking { width: clamp(390px, 34vw, 470px); margin: auto 0 auto 2vw; padding: 2rem 0 5vh; }
  h1 { font-family: var(--font-display); font-size: clamp(3.75rem, 5.4vw, 4.85rem);
    font-weight: 550; letter-spacing: -.05em; line-height: 1.08; white-space: nowrap; }
  h1 em { color: var(--color-accent); font-weight: 500; }
  .intro { font-size: 1.16rem; line-height: 1.5; max-width: 27rem; color: #d9e0f0; margin: 1.25rem 0 1.6rem; }
  .field { min-height: 56px; border-color: #ffffff30; }
  .field:focus-within { border-color: var(--color-accent); }
  .modes { display: flex; border-bottom: 1px solid var(--color-border); margin-bottom: 1.5rem; }
  .modes button {
    display: flex; align-items: center; justify-content: center; gap: .45rem;
    flex: 1; min-height: 56px; margin-bottom: -1px; border-bottom: 2px solid transparent;
    font-weight: 600; font-size: 1rem; color: var(--color-muted);
  }
  .modes button:hover { color: var(--color-ink); }
  .modes button[aria-pressed=true] { color: var(--color-accent); border-color: currentColor; }
  label { display: block; font-size: 1rem; margin-bottom: .45rem; font-weight: 550; }
  .optional { color: var(--color-muted); margin-left: .25rem; font-weight: 400; font-size: .8125rem; }
  .avatar { display: flex; align-items: center; gap: .45rem; padding: 0 .85rem; font-size: 1.35rem; }
  .avatar:hover, .avatar:focus-visible { color: var(--color-accent); }
  .choice { font-size: 1.6rem; border-radius: .75rem; }
  .choice[aria-pressed=true], .choice:hover { background: var(--color-border); }
  .profile { margin-bottom: 1.15rem; padding-right: 1rem; }
  .profile::before { content: ""; height: 24px; width: 1px; background: var(--color-border); order: 1; }
  .profile input { order: 2; padding-left: 1rem; }
  .settings { display: grid; grid-template-columns: minmax(0, 1fr) max(36%, 134px); gap: 1rem; }
  .seats .tool { padding: 0; }
  .seats input { appearance: textfield; text-align: center; }
  .seats input::-webkit-inner-spin-button, .seats input::-webkit-outer-spin-button { appearance: none; }
  .submit { margin-top: 1.7rem; width: 100%; min-height: 60px; font-size: 1.12rem; gap: .8rem;
    background: linear-gradient(105deg, #ffda8b, #ffb966); }
  @media (max-width: 1150px) {
    .art { object-position: 65% center; }
    .lobby::before { background: linear-gradient(#061226cc, transparent 19%),
      linear-gradient(90deg, #061226f5, #061226df 36%, transparent 68%); }
  }
  @media (max-width: 860px), (max-width: 1024px) and (orientation: portrait) {
    .lobby {
      --scene-height: clamp(210px, 43svh, 480px);
      padding: calc(var(--safe-top) + .7rem) max(5vw, var(--safe-right)) calc(var(--safe-bottom) + 1rem) max(5vw, var(--safe-left));
    }
    .art, .lobby::before { height: var(--scene-height); }
    .art { object-position: 89% center; }
    .lobby::before { background: linear-gradient(#04122ae0, transparent 28% 57%, var(--color-bg) 99%); }
    .booking { width: min(100%, 460px); margin: calc(var(--scene-height) * .79 - 56px) auto 0; padding: 0; }
    h1 { text-align: center; font-size: min(12vw, 4.5rem); }
    .intro { text-align: center; margin: .8rem auto; font-size: 1rem; max-width: 340px; }
    .field { min-height: 52px; }
    .modes { margin-bottom: 1rem; }
    .modes button { letter-spacing: -.025em; }
    .submit { margin-top: 1.3rem; min-height: 55px; }
    .profile { margin-bottom: .85rem; }
    .settings { gap: .75rem; grid-template-columns: minmax(0, 1fr) max(38%, 134px); }
  }
  @media (max-width: 660px) {
    header button span { display: none; }
    header .quiet, header .tool { padding: 0; background: none; border: 0; }
    header button :global(svg) { width: 22px; height: 22px; }
  }
  @media (max-width: 860px) and (max-height: 745px) {
    .lobby { --scene-height: 35svh; }
    .modes { margin-bottom: .65rem; }
    .modes button { min-height: 46px; }
    .intro, .profile { margin-block: .45rem; }
    .submit { margin-top: 1rem; }
  }
  @media (max-width: 370px) {
    .optional { display: none; }
    .modes button { font-size: .875rem; gap: .25rem; }
    .settings { gap: .5rem; }
    dialog { padding: .8rem; }
  }
  @media (max-height: 620px) and (orientation: portrait) {
    .lobby { --scene-height: 30svh; }
    .intro { font-size: .9375rem; line-height: 1.35; }
    .submit { min-height: 50px; margin-top: .75rem; }
  }
  @media (max-height: 540px) and (orientation: landscape) {
    .lobby { --scene-height: 100%; padding-block: var(--safe-top) max(6px, var(--safe-bottom)); }
    .lobby::before { background: linear-gradient(90deg, #061226 0%, #061226d9 41%, #06122626 78%); }
    .booking { width: min(390px, 100%); margin: auto 0; padding: 0; }
    .intro { display: none; }
    h1 { font-size: 2rem; text-align: left; }
    .modes, .profile { margin-block: 0 6px; }
    .modes button { min-height: 44px; }
    label { margin-bottom: 4px; }
    .field, .submit { min-height: 46px; }
    .submit { margin-top: 10px; }
  }
</style>
