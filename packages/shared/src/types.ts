export type VideoSourceKind =
  | 'html5'
  | 'hls'
  | 'youtube'
  | 'vk'
  | 'rutube'
  | 'external';

export type VideoSource = {
  kind: VideoSourceKind;
  url: string;
  embedUrl?: string;
  videoId?: string;
  ownerId?: string;
  hash?: string;
  startSec?: number;
  title?: string;
  originalInput: string;
};

export type ParticipantStatus =
  | 'in_room'
  | 'watching'
  | 'buffering'
  | 'ad'
  | 'disconnected';

export type WaitingReasons = {
  buffering: boolean;
  ad: boolean;
  manual: boolean;
};

export type Participant = {
  id: string;
  name: string;
  avatar: string;
  status: ParticipantStatus;
  connected: boolean;
  joinedAtMs: number;
  waitingReasons: WaitingReasons;
};

export type ManualAction = 'start' | 'pause' | 'resume';

export type RoomState = {
  manualAction?: ManualAction;
  seq: number;
  source: VideoSource | null;
  playing: boolean;
  anchorPositionSec: number;
  anchorServerMs: number;
  rate: number;
  waitingFor: string[];
};

export type SyncCommand =
  | { type: 'manual'; action: ManualAction; baseSeq: number }
  | { type: 'play'; baseSeq: number; positionSec?: number }
  | { type: 'pause'; baseSeq: number; positionSec?: number }
  | { type: 'seek'; baseSeq: number; positionSec: number }
  | { type: 'load'; baseSeq: number; source: VideoSource }
  | { type: 'rate'; baseSeq: number; rate: number };

export type RoomMeta = {
  roomId: string;
  hasPassword: boolean;
  maxParticipants: number;
  participantCount: number;
};

export type RoomSnapshot = {
  roomId: string;
  selfId: string;
  maxParticipants: number;
  state: RoomState;
  participants: Participant[];
  serverNowMs: number;
};
