// ───── CURSOR TYPES ──────────────────────────────

export type TMessageCursorKeyFormat = 'uuid' | 'conversation_key';

export type TCompositeCursor = {
  ts: string;
  id: string;
};

export type TActivityCursor = {
  at: string;
  id: string;
};
