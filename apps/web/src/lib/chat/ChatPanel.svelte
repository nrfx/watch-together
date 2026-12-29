<script lang="ts">
  import { onMount, tick, untrack } from 'svelte';
  import { Check, CheckCheck, MessageCircle, Send, Smile, Sticker, Plus, X } from '@lucide/svelte';
  import { reactions, messageLimit, stickerLimit, notoStickers } from '@watch-together/shared';
  import type { RoomSocket } from '../socket/roomSocket';
  import { ChatStore } from './chatStore.svelte';
  import StickerImage from './StickerImage.svelte';
  import EmojiPicker from './EmojiPicker.svelte';

  let { socket, selfId, uploadToken, visible, onClose }: {
    visible: boolean; onClose: () => void;
    socket: RoomSocket; selfId: string; uploadToken: string;
  } = $props();

  const chat = untrack(() => new ChatStore(socket, selfId));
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
  <header class="flex items-center gap-2 border-b border-border py-1 pl-4 pr-1">
    <MessageCircle size={18} class="text-accent" />
    <h2 class="font-semibold">Чат</h2>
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
    {#each chat.messages as m (m.id)}
      {#if m.kind === 'system'}
        <p data-testid="chat-system" class="my-3 text-center text-xs text-muted">
          {clock.format(m.createdAtMs)} · {m.senderName} · {m.body}
        </p>
      {:else}
        <article class={{ mine: m.senderId === selfId }} data-testid="chat-message">
          {#if m.senderId !== selfId}
            <div class="mb-1 text-xs text-muted">{m.senderAvatar} {m.senderName}</div>
          {/if}
          {#if m.kind === 'sticker'}
            <StickerImage id={m.body} token={uploadToken} />
          {:else}
            <p class="bubble">{m.body}</p>
          {/if}
          <div class="mt-1 flex items-center gap-1 text-xs text-muted">
            <time datetime={new Date(m.createdAtMs).toISOString()}>{clock.format(m.createdAtMs)}</time>
            {#if m.senderId === selfId}
              {#if m.delivered}
                <CheckCheck size={14} class="text-accent" /> Доставлено
              {:else}
                <Check size={14} /> Отправлено
              {/if}
            {/if}
          </div>
        </article>
      {/if}
    {/each}
  </div>

  <div class="relative border-t border-border">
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
          <div class="grid max-h-[min(32dvh,230px)] grid-cols-4 overflow-y-auto p-1" data-testid="sticker-list">
            {#each stickers as id (id)}
              <button class="aspect-square rounded-xl p-1 hover:bg-surface-2" disabled={!online || chat.sending || uploading}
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
    <div class="flex justify-evenly px-2" role="group" aria-label="Реакции на видео">
      {#each reactions as emoji}
        <button class="reaction" aria-label={'Реакция ' + emoji} disabled={!online}
          onclick={() => socket.volatile.emit('reaction:send', emoji)}>{emoji}</button>
      {/each}
    </div>
    {#if chat.error}
      <p role="alert" class="px-3 pb-2 text-sm text-danger">{chat.error}</p>
    {/if}
    <form class="mx-2 mb-2 flex items-end rounded-xl border border-border bg-bg focus-within:border-accent"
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
    display: grid;
    grid-template-rows: auto minmax(0, 1fr) auto;
    min-width: 0;
    height: 100%;
    border: 1px solid var(--color-border);
    border-radius: 1rem;
    background: var(--color-surface);
  }

  .history {
    padding: .75rem 1rem;
    overflow-y: auto;
    overflow-anchor: none;
    overflow-wrap: anywhere;
    scrollbar-width: thin;
    scrollbar-color: var(--color-border) transparent;
  }
  article { display: flex; flex-direction: column; align-items: flex-start; margin: .6rem 0; }
  article.mine { align-items: flex-end; }
  .bubble {
    max-width: 88%;
    white-space: pre-wrap;
    font-size: 1rem;
    line-height: 1.4;
    padding: .55rem .8rem;
    border-radius: 1rem 1rem 1rem .25rem;
    background: #2b2a30;
  }
  .mine .bubble { background: #51361f; border-radius: 1rem 1rem .25rem 1rem; }
  button { min-height: 44px; min-width: 44px; cursor: pointer; }
  button:disabled { opacity: .48; cursor: default; }
  form button, .tray button { display: flex; align-items: center; justify-content: center; color: var(--color-muted); }
  button:hover, button[aria-pressed=true], button.send { color: var(--color-accent); }
  button.reaction { font-size: 1.25rem; border-radius: .75rem; }
  button.reaction:hover { background: var(--color-surface-2); }
  .tray {
    position: absolute;
    bottom: 100%;
    width: 100%;
    background: var(--color-surface);
    border-top: 1px solid var(--color-border);
    box-shadow: 0 -12px 20px #0002;
    border-radius: 1rem 1rem 0 0;
    z-index: 20;
    max-height: min(440px, calc(var(--vvh, 100dvh) - 106px));
    overflow-y: auto;
  }
  .tray a { display: inline-flex; min-height: 44px; align-items: center; text-decoration: underline; text-underline-offset: 3px; }
  textarea { field-sizing: content; max-height: min(7rem, 16dvh); }
  @media (max-width: 1024px) {
    :global(html[data-keyboard]) .chat:focus-within { grid-template-rows: minmax(0, 1fr) auto; }
    :global(html[data-keyboard]) .chat:focus-within header,
    :global(html[data-keyboard]) .chat:focus-within [role="group"] { display: none; }
    :global(html[data-keyboard]) .chat:focus-within .history { padding-block: 0; }
    :global(html[data-keyboard]) .chat:focus-within form { margin: 4px; }
    :global(html[data-keyboard]) .chat:focus-within textarea { max-height: 44px; }
  }
</style>
