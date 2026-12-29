import { type ChatMessage, type ChatSend, type Typing } from '@watch-together/shared';
import type { RoomSocket } from '../socket/roomSocket';

// randomUUID is unavailable on phones connected via plain HTTP on a LAN.
function messageId() {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 15) | 64;
  b[8] = (b[8] & 63) | 128;
  return Array.from(b, (byte, i) =>
    ([4, 6, 8, 10].includes(i) ? '-' : '') + byte.toString(16).padStart(2, '0')).join('');
}

export class ChatStore {
  messages = $state.raw<ChatMessage[]>([]);
  custom = $state.raw<string[]>([]);
  typing = $state.raw<Typing[]>([]);
  more = $state(false);
  loading = $state(false);
  sending = $state(false);
  error = $state('');
  #retry?: ChatSend;
  #timers = new Map<string, ReturnType<typeof setTimeout>>();
  #lastTyping = 0;
  #idle?: ReturnType<typeof setTimeout>;

  constructor(readonly socket: RoomSocket, readonly selfId: string) {}

  listen() {
    const incoming = (msg: ChatMessage) => this.#merge([msg]);
    const delivered = (ids: number[]) => {
      const updates = new Set(ids);
      this.messages = this.messages.map(m => updates.has(m.id) ? { ...m, delivered: true } : m);
    };
    const typing = (event: Typing) => {
      if (event.senderId === this.selfId) return;
      clearTimeout(this.#timers.get(event.senderId));
      this.#timers.delete(event.senderId);
      this.typing = this.typing.filter(t => t.senderId !== event.senderId);
      if (event.active) {
        this.typing = [...this.typing, event];
        this.#timers.set(event.senderId, setTimeout(() => typing({ ...event, active: false }), 3500));
      }
    };
    const sticker = (id: string) => { this.custom = [id, ...this.custom.filter(value => value !== id)]; };
    this.socket.on('chat:message', incoming);
    this.socket.on('chat:typing', typing);
    this.socket.on('chat:delivered', delivered);
    this.socket.on('chat:sticker', sticker);
    return () => {
      this.socket.off('chat:message', incoming);
      this.socket.off('chat:typing', typing);
      this.socket.off('chat:delivered', delivered);
      this.socket.off('chat:sticker', sticker);
      this.#timers.forEach(timer => clearTimeout(timer));
      clearTimeout(this.#idle);
    };
  }

  #merge(batch: ChatMessage[]) {
    const messages = new Map(this.messages.map(m => [m.id, m]));
    const received = [];
    for (const msg of batch) {
      if (!messages.get(msg.id)?.delivered) messages.set(msg.id, msg);
      if (msg.kind !== 'system' && msg.senderId !== this.selfId && !msg.delivered) received.push(msg.id);
    }
    this.messages = Array.from(messages.values()).sort((a, b) => a.id - b.id);
    if (received.length) this.socket.emit('chat:received', received);
  }

  async history(before?: number) {
    this.loading = true;
    this.error = '';
    try {
      const result = await this.socket.timeout(8000).emitWithAck('chat:history', { before });
      if (!result.ok) {
        this.error = result.message;
        return;
      }
      if (!before) this.messages = [];
      this.#merge(result.messages);
      this.custom = result.custom;
      this.more = result.more;
    } catch {
      this.error = 'Не удалось загрузить историю. Проверьте подключение.';
    } finally {
      this.loading = false;
    }
  }

  setTyping(active: boolean) {
    clearTimeout(this.#idle);
    if (!active && !this.#lastTyping) return;
    if (active) this.#idle = setTimeout(() => this.setTyping(false), 2200);
    if (active && Date.now() - this.#lastTyping < 1200) return;
    this.#lastTyping = active ? Date.now() : 0;
    this.socket.volatile.emit('chat:typing', active);
  }

  async send(kind: ChatSend['kind'], body: string) {
    if (!body || !this.socket.connected || this.sending) return false;
    this.setTyping(false);
    this.error = '';
    this.sending = true;
    const payload = this.#retry?.kind === kind && this.#retry.body === body
      ? this.#retry : { kind, body, clientMsgId: messageId() };
    try {
      const result = await this.socket.timeout(8000).emitWithAck('chat:send', payload);
      if (!result.ok) {
        this.error = result.message;
        return false;
      }
      this.#retry = undefined;
      this.#merge([result.message]);
      return true;
    } catch {
      this.#retry = payload;
      this.error = 'Нет подтверждения от сервера. Повторите отправку.';
      return false;
    } finally {
      this.sending = false;
    }
  }
}
