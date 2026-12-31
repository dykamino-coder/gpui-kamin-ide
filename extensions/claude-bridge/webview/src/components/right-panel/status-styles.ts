// One look for a step of the plan (5 states), of the to-do list (3) and of the
// list inside a call.

export type Status = 'pending' | 'in_progress' | 'completed' | 'cancelled' | 'failed'

export interface StatusStyle {
  icon: string
  /** The colour of the sign. */
  accent: string
  /** What a screen reader says in place of the sign. */
  name: string
  /** Nothing more happens with it: the text is struck through. */
  over: boolean
}

export const STATUS_STYLES: Record<Status, StatusStyle> = {
  pending: { icon: 'fa-regular fa-circle', accent: 'var(--text-muted)', name: 'To do', over: false },
  in_progress: { icon: 'fas fa-circle-half-stroke', accent: 'var(--accent-primary)', name: 'In progress', over: false },
  completed: { icon: 'fas fa-circle-check', accent: 'var(--accent-green)', name: 'Done', over: true },
  cancelled: { icon: 'fas fa-ban', accent: 'var(--text-muted)', name: 'Skipped', over: true },
  failed: { icon: 'fas fa-triangle-exclamation', accent: 'var(--accent-red)', name: 'Failed', over: false },
}
