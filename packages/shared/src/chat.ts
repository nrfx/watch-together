import { z } from 'zod';
import stickers from './stickers.json' with { type: 'json' };

export const notoStickers: Readonly<Record<string, string>> = stickers;
export const reactions = ['❤️', '😂', '😮', '😢', '🔥'] as const;
export type Reaction = (typeof reactions)[number];
export const reactionSchema = z.enum(reactions);
export const stickerLimit = 512 * 1024;
export const messageLimit = 2000;
export const historyPageSize = 50;
export const historySchema = z.object({ before: z.int().positive().optional() });
export const receiptSchema = z.array(z.int().positive()).min(1).max(historyPageSize);
export const chatSendSchema = z.discriminatedUnion('kind', [
  z.object({
    clientMsgId: z.uuid(),
    kind: z.literal('text'),
    body: z.string().trim().min(1).max(messageLimit),
  }),
  z.object({
    clientMsgId: z.uuid(),
    kind: z.literal('sticker'),
    body: z.union([z.uuid(), z.string().max(64).refine(id => Object.hasOwn(notoStickers, id))]),
  }),
]);

export type ChatSend = z.infer<typeof chatSendSchema>;
export type ChatMessage = {
  id: number;
  senderId: string;
  senderName: string;
  senderAvatar: string;
  kind: 'text' | 'sticker' | 'system';
  body: string;
  createdAtMs: number;
  delivered: boolean;
};
export type ChatHistory = { messages: ChatMessage[]; more: boolean; custom: string[] };
export type Typing = { senderId: string; name: string; active: boolean };
type Failure = { ok: false; message: string };
export type ClientChatEvents = {
  'chat:send': (payload: ChatSend, ack: (result: { ok: true; message: ChatMessage } | Failure) => void) => void;
  'chat:history': (query: z.infer<typeof historySchema>, ack: (result: ({ ok: true } & ChatHistory) | Failure) => void) => void;
  'chat:received': (ids: number[]) => void;
  'chat:typing': (active: boolean) => void;
  'reaction:send': (emoji: Reaction) => void;
};
export type ServerChatEvents = {
  'chat:message': (message: ChatMessage) => void;
  'chat:delivered': (ids: number[]) => void;
  'chat:typing': (typing: Typing) => void;
  'chat:sticker': (id: string) => void;
  'reaction:burst': (emoji: Reaction) => void;
};
