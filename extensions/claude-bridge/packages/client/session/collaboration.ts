export type CollaborationMode = 'default' | 'plan'
export interface CollaborationState {
  selected: CollaborationMode
  available: CollaborationMode[]
}

export const isCollaborationMode = (value: unknown): value is CollaborationMode =>
  value === 'default' || value === 'plan'

export function isCollaborationState(value: unknown): value is CollaborationState {
  if (!value || typeof value !== 'object') return false
  const { selected, available } = value as Partial<CollaborationState>
  return isCollaborationMode(selected) && Array.isArray(available) && available.every(isCollaborationMode)
}

// Ordinary turns need no preset. A host offering only Plan can still leave it.
export function canChooseCollaboration(
  state: CollaborationState | undefined,
  mode: unknown,
): mode is CollaborationMode {
  return !!state && (mode === 'default' || (mode === 'plan' && state.available.includes(mode)))
}
