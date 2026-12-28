import type { RoomMeta } from '@watch-together/shared';

export type CreatedRoom = {
  roomId: string;
  hasPassword: boolean;
  maxParticipants: number;
};

export async function createRoom(params: {
  password?: string;
  maxParticipants?: number;
}): Promise<{ ok: true; data: CreatedRoom } | { ok: false; error: string }> {
  try {
    const res = await fetch('/api/rooms', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        password: params.password?.trim() || undefined,
        maxParticipants: params.maxParticipants ?? 2,
      }),
    });
    const body = (await res.json()) as Partial<CreatedRoom & { error: string }>;
    if (!res.ok || !body.roomId) {
      return {
        ok: false,
        error: body.error ?? 'Не удалось создать комнату.',
      };
    }
    return {
      ok: true,
      data: {
        roomId: body.roomId,
        hasPassword: Boolean(body.hasPassword),
        maxParticipants: body.maxParticipants ?? 2,
      },
    };
  } catch {
    return { ok: false, error: 'Сервер недоступен. Попробуйте ещё раз.' };
  }
}

export async function fetchRoomMeta(
  roomId: string,
): Promise<{ ok: true; data: RoomMeta } | { ok: false; error: string; status: number }> {
  try {
    const res = await fetch(`/api/rooms/${encodeURIComponent(roomId)}`);
    const body = (await res.json()) as Partial<RoomMeta & { error: string }>;
    if (!res.ok || !body.roomId) {
      return {
        ok: false,
        status: res.status,
        error: body.error ?? 'Комната не найдена.',
      };
    }
    return {
      ok: true,
      data: {
        roomId: body.roomId,
        hasPassword: Boolean(body.hasPassword),
        maxParticipants: body.maxParticipants ?? 2,
        participantCount: body.participantCount ?? 0,
      },
    };
  } catch {
    return {
      ok: false,
      status: 0,
      error: 'Не удалось подключиться к серверу.',
    };
  }
}

export async function verifyRoomPassword(
  roomId: string,
  password: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const res = await fetch(`/api/rooms/${encodeURIComponent(roomId)}/verify`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password }),
    });
    const body = (await res.json()) as { ok?: boolean; error?: string };
    if (!res.ok || !body.ok) {
      return { ok: false, error: body.error ?? 'Неверный пароль.' };
    }
    return { ok: true };
  } catch {
    return { ok: false, error: 'Ошибка соединения с сервером.' };
  }
}
