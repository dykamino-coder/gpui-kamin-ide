import { signal } from '@preact/signals'
import type { SavedSession } from '@kamin/bridge-contracts/types'

// Saved sessions store. Sourced from `bridge.getSavedSessions()` and
// kept in sync via `onSavedSessionsChanged`. Promoted to a signal so
// non-sidebar components (TabsBar in particular) can fall back to the
// human-readable session label when a pinned ghost tab carries no
// title of its own.
export const savedSessionsSignal = signal<SavedSession[]>([])
