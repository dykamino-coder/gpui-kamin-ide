// Per-tab scroll position memory for the JSONL chat viewer.
//
// Saved on every scroll event, restored on tab switch. `atBottom` is the
// authoritative pin state: when true, "restore" means snap to the new bottom
// (the tab may have grown while we were away), otherwise we set scrollTop to
// the saved row anchor (falling back to the saved offset when that row is gone).
//
// Module-level singleton — survives every renderer mount/unmount as long as
// the renderer process lives. Cleared implicitly on app reload.

import type { ScrollAnchor } from '../components/jsonl-viewer/scroll-anchor'

export interface TabScroll {
  scrollTop: number
  atBottom: boolean
  /** The top visible row and its offset: the place that survives a rebuilt window. */
  anchor?: ScrollAnchor | null
}

export const tabScrollMemory = new Map<string, TabScroll>()
