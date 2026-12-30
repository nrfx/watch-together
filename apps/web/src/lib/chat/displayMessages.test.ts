import { expect, test } from 'vitest';
import type { ChatMessage } from '@watch-together/shared';
import { displayMessages } from './displayMessages';

test('only consecutive seeks by one viewer share a row, with the final position', () => {
  function event(id: number, senderId = 'a', body = 'перемотка на 0∶10', kind: ChatMessage['kind'] = 'system'): ChatMessage {
    return { id, senderId, senderName: 'Имя', senderAvatar: '🦊', kind, body, createdAtMs: id, delivered: true };
  }
  const history = [event(1), event(2), event(3, 'a', 'перемотка на 0∶30'), event(4, 'b'),
    event(5, 'b', 'пауза'), event(6, 'b'), event(7, 'b', 'перемотка на 0∶10', 'text'), event(8, 'b')];
  expect(displayMessages(history).map(r => [r.message.id, r.seeks])).toEqual([
    [3, 3], [4, 1], [5, 0], [6, 1], [7, 0], [8, 1],
  ]);
  expect(history).toHaveLength(8);
});
