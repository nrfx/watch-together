import type { ChatMessage } from '@watch-together/shared';

// The server sends localized system text. Keep the original history untouched,
// including when a page of older messages extends the same group.
export function displayMessages(messages: readonly ChatMessage[]) {
  const rows: { message: ChatMessage; seeks: number }[] = [];
  for (const message of messages) {
    const isSeek = message.kind === 'system' && message.body.startsWith('перемотка на ');
    const previous = rows.at(-1);
    if (isSeek && previous?.seeks && previous.message.senderId === message.senderId) {
      previous.message = message;
      previous.seeks++;
    } else {
      rows.push({ message, seeks: isSeek ? 1 : 0 });
    }
  }
  return rows;
}
