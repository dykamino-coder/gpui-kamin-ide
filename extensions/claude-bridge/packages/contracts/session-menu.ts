export const SESSION_MENU = 'session:menu'
export type SessionMenuAction = 'state' | 'pin' | 'unpin' | 'delete' | 'explorer' | 'terminal'
export type SessionMenuResult =
  | { ok: true; pinned?: boolean; hasFolder?: boolean }
  | { ok: false; error?: string }
