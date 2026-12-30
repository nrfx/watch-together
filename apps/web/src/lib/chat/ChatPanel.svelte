<script lang="ts">
  import { onMount, tick, untrack } from 'svelte';
  import { Check, CheckCheck, FastForward, MessageCircle, Send, Smile, Sticker, Plus, X } from '@lucide/svelte';
  import { reactions, messageLimit, stickerLimit, notoStickers } from '@watch-together/shared';
  import type { RoomSocket } from '../socket/roomSocket';
  import { ChatStore } from './chatStore.svelte';
  import { displayMessages } from './displayMessages';
  import StickerImage from './StickerImage.svelte';
  import EmojiPicker from './EmojiPicker.svelte';

  let { socket, selfId, uploadToken, visible, onClose }: {
    visible: boolean; onClose: () => void;
    socket: RoomSocket; selfId: string; uploadToken: string;
  } = $props();

  const chat = untrack(() => new ChatStore(socket, selfId));
  const rows = $derived(displayMessages(chat.messages));
  const clock = new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit' });
  let input: HTMLTextAreaElement;
  let scroll: HTMLDivElement;
  let fileInput = $state<HTMLInputElement>();
  let draft = $state('');
  let paging = false;
  let uploading = $state(false);
  let panel = $state<'emoji' | 'stickers' | null>(null);
  const online = $derived(Boolean(uploadToken));
  const stickers = $derived([...chat.custom, ...Object.keys(notoStickers)]);

  onMount(() => chat.listen());
  $effect(() => {
    if (uploadToken) void untrack(() => chat.history());
  });

  $effect(() => {
    if (visible) void tick().then(bottom);
    else panel = null;
  });

  function bottom() {
    scroll.scrollTop = scroll.scrollHeight;
  }

  $effect.pre(() => {
    const last = chat.messages.at(-1);
    if (!scroll || !last || paging) return;
    if (last.senderId === selfId || scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop < 85) {
      void tick().then(bottom);
    }
  });

  async function older() {
    paging = true;
    const height = scroll.scrollHeight;
    await chat.history(chat.messages[0]?.id);
    await tick();
    scroll.scrollTop += scroll.scrollHeight - height;
    paging = false;
  }

  async function sendText() {
    if (!online || chat.sending || !draft.trim()) return;
    const value = draft;
    if (await chat.send('text', value.trim())) {
      if (draft === value) draft = '';
      panel = null;
      await tick();
      bottom();
    }
  }

  function selectEmoji(emoji: string) {
    const start = input.selectionStart;
    const next = draft.slice(0, start) + emoji + draft.slice(input.selectionEnd);
    if (next.length > messageLimit) return;
    draft = next;
    panel = null;
    input.focus();
    void tick().then(() => input.setSelectionRange(start + emoji.length, start + emoji.length));
    chat.setTyping(true);
  }

  async function sendSticker(id: string) {
    if (await chat.send('sticker', id)) panel = null;
  }

  async function upload() {
    if (!fileInput) return;
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (!file || !online || uploading) return;
    if (file.size > stickerLimit) {
      chat.error = 'Максимальный размер 512 КБ.';
      return;
    }
    const form = new FormData();
    form.append('sticker', file);
    uploading = true;
    chat.error = '';
    try {
      const response = await fetch('/api/stickers', {
        method: 'POST', headers: { Authorization: 'Bearer ' + uploadToken }, body: form,
      });
      const result = await response.json();
      if (!response.ok) {
        chat.error = result.error || 'Не удалось добавить стикер.';
        return;
      }
      await sendSticker(result.id);
    } catch {
      chat.error = 'Не удалось загрузить стикер. Проверьте подключение.';
    } finally {
      uploading = false;
    }
  }
</script>

<section class="chat" aria-label="Чат комнаты" data-testid="chat">
  <header class="flex items-center gap-2.5 border-b border-white/10 pl-4 pr-2">
    <MessageCircle size={21} class="text-accent" />
    <h2 class="font-display font-semibold">Чат</h2>
    {#if !online}
      <span class="text-xs text-muted">Переподключение…</span>
    {:else if chat.typing.length}
      <span data-testid="typing" class="truncate text-xs text-accent">
        {chat.typing.map(t => t.name).join(', ')} {chat.typing.length > 1 ? 'печатают' : 'печатает'}…
      </span>
    {/if}
    <button class="tool ml-auto" aria-label="Закрыть чат" data-testid="close-chat-btn" onclick={onClose}>
      <X size={18} />
    </button>
  </header>

  <div class="history" bind:this={scroll} role="log" aria-label="Сообщения" data-testid="chat-log">
    {#if chat.more}
      <button class="mx-auto block text-xs text-accent" disabled={chat.loading || !online} onclick={older}>
        {chat.loading ? 'Загрузка…' : 'Ранние сообщения'}
      </button>
    {/if}
    {#if !chat.messages.length}
      <div class="grid h-full place-content-center justify-items-center gap-3 text-center text-sm text-muted">
        <MessageCircle size={32} strokeWidth={1.4} />
        {chat.loading ? 'Загружаем историю…' : 'Отправьте первое сообщение'}
      </div>
    {/if}
    {#each rows as { message: m, seeks } (m.id)}
      {#if m.kind === 'system'}
        <p data-testid="chat-system" class="system text-xs text-muted"
          title={clock.format(m.createdAtMs) + ' · ' + m.senderName + ' · ' + m.body}>
          {#if seeks}<FastForward size={14} class="shrink-0"/>{/if}
          <span class="truncate">{m.senderName}</span>
          <span>· {seeks > 1 ? m.body.replace(' на ', ' ×' + seeks + ' · ') : m.body}</span>
        </p>
      {:else}
        <article class={{ mine: m.senderId === selfId }} data-testid="chat-message">
          {#if m.senderId !== selfId}
            <span class="avatar-disc">{m.senderAvatar}</span>
          {/if}
          <div class="meta flex items-center gap-1 text-xs text-muted">
            {#if m.senderId !== selfId}
              <span class="truncate font-semibold text-accent">{m.senderName}</span>
            {/if}
            <time datetime={new Date(m.createdAtMs).toISOString()}>{clock.format(m.createdAtMs)}</time>
            {#if m.senderId === selfId}
              {#if m.delivered}
                <CheckCheck size={16} class="text-accent" /><span class="sr-only">Доставлено</span>
              {:else}
                <Check size={16} /><span class="sr-only">Отправлено</span>
              {/if}
            {/if}
          </div>
          {#if m.kind === 'sticker'}
            <StickerImage id={m.body} token={uploadToken} />
          {:else}
            <p class="bubble">{m.body}</p>
          {/if}
        </article>
      {/if}
    {/each}
  </div>

  {#if panel}
    <div class="tray">
      <div class="flex items-center justify-between pl-3">
        <strong class="text-sm">{panel === 'emoji' ? 'Эмодзи' : 'Стикеры'}</strong>
        <button aria-label="Закрыть" onclick={() => panel = null}><X size={18} /></button>
      </div>
      {#if panel === 'emoji'}
        <EmojiPicker select={selectEmoji} />
      {:else}
        <input hidden type="file" accept="image/png,image/webp" data-testid="sticker-file"
          bind:this={fileInput} onchange={upload} />
        <button class="flex w-full items-center justify-center gap-2 text-sm text-accent"
          disabled={!online || uploading || chat.sending} onclick={() => fileInput?.click()}>
          <Plus size={16}/> {uploading ? 'Загрузка…' : 'Добавить и отправить'}
        </button>
        <p class="mb-2 text-center text-xs text-muted">PNG или WebP до 512 КБ · Видно всей комнате</p>
        <div class="grid max-h-[min(32dvh,230px)] auto-rows-max grid-cols-4 overflow-y-auto p-1" data-testid="sticker-list">
          {#each stickers as id (id)}
            <button class="aspect-square w-full rounded-xl p-1 hover:bg-surface-2" disabled={!online || chat.sending || uploading}
              data-testid="sticker-option" onclick={() => sendSticker(id)}>
              <StickerImage {id} token={uploadToken} small />
            </button>
          {/each}
        </div>
        <p class="py-2 text-center text-xs text-muted">
          <a href="https://googlefonts.github.io/noto-emoji-animation/" target="_blank" rel="noreferrer">Noto Animated Emoji by Google</a>
          · <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noreferrer">CC BY 4.0</a>
        </p>
      {/if}
    </div>
  {/if}

  <div>
    <div class="flex justify-evenly px-2" role="group" aria-label="Реакции на видео">
      {#each reactions as emoji}
        <button class="reaction" aria-label={'Реакция ' + emoji} disabled={!online}
          onclick={() => socket.volatile.emit('reaction:send', emoji)}>{emoji}</button>
      {/each}
    </div>
    {#if chat.error}
      <p role="alert" class="px-3 pb-2 text-sm text-danger">{chat.error}</p>
    {/if}
    <form class="flex items-end rounded-2xl border border-border bg-bg focus-within:border-accent"
      onsubmit={event => { event.preventDefault(); void sendText(); }}>
      <button type="button" aria-label="Эмодзи" aria-pressed={panel === 'emoji'}
        onclick={() => panel = panel === 'emoji' ? null : 'emoji'}><Smile size={20} /></button>
      <button type="button" aria-label="Стикеры" aria-pressed={panel === 'stickers'}
        onclick={() => panel = panel === 'stickers' ? null : 'stickers'}><Sticker size={20} /></button>
      <textarea data-testid="chat-input" class="min-w-0 flex-1 resize-none py-2.5 text-base outline-none"
        rows="1" placeholder="Сообщение" aria-label="Сообщение" maxlength={messageLimit}
        bind:this={input} bind:value={draft} oninput={event => chat.setTyping(Boolean(event.currentTarget.value.trim()))}
        onfocus={() => panel = null} onblur={() => chat.setTyping(false)}
        onkeydown={event => {
          if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
            event.preventDefault();
            void sendText();
          }
        }}></textarea>
      <button type="submit" class="send" data-testid="chat-send" aria-label="Отправить"
        disabled={!online || !draft.trim() || chat.sending}><Send size={18} /></button>
    </form>
  </div>
</section>

<style>
  .chat {
    position: relative;
    display: grid;
    grid-template-rows: auto minmax(0, 1fr) auto;
    min-width: 0;
    height: 100%;
    border: 1px solid var(--color-border);
    border-radius: 1.35rem;
    background: var(--color-surface);
  }

  header { min-height: 64px; }
  h2 { font-size: 1.35rem; letter-spacing: -.03em; }
  .history {
    padding: .75rem 1rem;
    overflow-y: auto;
    overflow-anchor: none;
    overflow-wrap: anywhere;
    scrollbar-width: thin;
    scrollbar-color: var(--color-border) transparent;
  }
  .system {
    display: flex; align-items: center; justify-content: center;
    gap: .35rem; margin-block: .9rem; white-space: nowrap;
  }
  article {
    position: relative; display: flex; flex-direction: column;
    align-items: flex-start; margin-bottom: .95rem; line-height: 1.35;
  }
  article:last-child { margin-bottom: 0; }
  article:not(.mine) { padding-left: 39px; }
  .meta { max-width: 100%; margin: 0 .15rem .25rem; }
  .avatar-disc { position: absolute; bottom: 0; left: 0; width: 30px; height: 30px; font-size: 1.125rem; }
  article.mine { align-items: flex-end; }
  .bubble {
    max-width: 100%;
    white-space: pre-wrap;
    font-size: 1rem;
    line-height: 1.4;
    padding: .55rem .8rem;
    border-radius: 1rem 1rem 1rem .25rem;
    background: #20324d;
  }
  .mine .bubble { max-width: 88%; background: #514033; color: #fff4db; border-radius: 1rem 1rem .25rem 1rem; }
  button { min-height: 44px; min-width: 44px; cursor: pointer; }
  button:disabled { opacity: .48; cursor: default; }
  form { margin: .3rem .8rem .8rem; padding: 3px; }
  form button, .tray button { display: flex; align-items: center; justify-content: center; color: var(--color-muted); }
  button:hover, button[aria-pressed=true] { color: var(--color-accent); }
  button.send { background: var(--color-accent); color: var(--color-bg); border-radius: 50%; }
  button.reaction { font-size: 1.25rem; border-radius: .75rem; }
  button.reaction:hover { background: var(--color-surface-2); }
  .tray {
    position: absolute;
    /* Span the history and its header, leaving the composer accessible. */
    grid-row: 1 / -2;
    bottom: 0;
    width: 100%;
    background: var(--color-surface);
    border-top: 1px solid var(--color-border);
    box-shadow: 0 -12px 20px #0002;
    border-radius: 1rem 1rem 0 0;
    z-index: 20;
    max-height: min(440px, 100%);
    overflow-y: auto;
  }
  .tray a { display: inline-flex; min-height: 44px; align-items: center; text-decoration: underline; text-underline-offset: 3px; }
  textarea { field-sizing: content; max-height: min(7rem, 16dvh); }
  @media (max-width: 1024px) {
    header { min-height: 46px; }
    h2 { font-size: 1.125rem; }
    .history { padding: .5rem .85rem; }
    .system, article { margin-block: .65rem; }
    form { margin: .2rem .65rem .65rem; }
    :global([data-overlay=true]) .history { padding: .25rem .55rem; }
    :global([data-overlay=true]) form { margin: 0 .4rem .4rem; padding: 0; }
    :global([data-overlay=true]) .bubble { padding: .4rem .55rem; }
    :global([data-overlay=true]) .system { letter-spacing: -.02em; }
    :global(html[data-keyboard]) .chat:focus-within { grid-template-rows: minmax(0, 1fr) auto; }
    :global(html[data-keyboard]) .chat:focus-within header,
    :global(html[data-keyboard]) .chat:focus-within [role="group"] { display: none; }
    :global(html[data-keyboard]) .chat:focus-within .history { padding-block: 0; }
    :global(html[data-keyboard]) .chat:focus-within form { margin: 4px; }
    :global(html[data-keyboard]) .chat:focus-within textarea { max-height: 44px; }
  }
</style>
