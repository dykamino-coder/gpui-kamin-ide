/** Another program, whose things a person can bring into Bridge. */
export type SourceId = 'claude' | 'codex' | 'antigravity'

/** One found on this computer. */
export interface SourceInfo {
  id: SourceId
  name: string
  /** Where it keeps its things, for example `~/.claude`. */
  folder: string
}

export type SourceItemKind =
  | 'plugin' | 'marketplace' | 'hook' | 'skill' | 'command' | 'agent' | 'rule' | 'connector' | 'sign-in' | 'instructions' | 'setting'

/** Compared with what was brought last:
 *  - `new`: not in Bridge, and never was brought;
 *  - `changed`: changed there only;
 *  - `both`: different there and here, a transfer replaces Bridge's own;
 *  - `kept`: changed in Bridge only;
 *  - `removed`: was brought and then removed in Bridge;
 *  - `same`: nothing to bring;
 *  - `gone`: its transfer failed, and it is not found there now. */
export type SourceItemState = 'new' | 'changed' | 'both' | 'kept' | 'removed' | 'same' | 'gone'

export interface SourceItem {
  /** `<kind>/<name in the source>`. */
  key: string
  kind: SourceItemKind
  name: string
  state: SourceItemState
  /** What it is, in one line. */
  description?: string
  /** What a transfer changes, for example `1.0 → 2.0`. */
  change?: string
  /** The plugin is registered at this version and only missing options will be filled. */
  settingsOnly?: true
  /** The events of the hooks in a plugin. */
  hooks?: string[]
  /** Keys of the items it does not work without. */
  needs?: string[]
  /** After a transfer it still leads into the folder of the source. */
  leadsBack?: boolean
  /** Turned off in the source. */
  off?: boolean
  /** The other program's sign-in is not brought: the person signs in again. */
  signInAgain?: boolean
  /** What else is different in Bridge: which engine does without it, what it comes without. */
  notes?: string[]
  /** Why its last transfer failed; `detail`: in the words of the system. */
  error?: string
  /** The error names changes that could not be undone. */
  partial?: true
  detail?: string
}

export interface SourceSelection {
  operation: string
  revisions: Record<string, string>
}

export interface SourceList {
  /** Opaque fingerprints of the listed source, local copy and effective target. */
  revisions?: Record<string, string>
  source: SourceId
  items: SourceItem[]
  /** Files that could not be read: what is in them is not in the list. */
  unreadable: Array<{ file: string; error: string }>
  /** What the person has there that Bridge has no place for. */
  stays?: string[]
  /** The transfer that goes on now. */
  running?: SourceProgress
  /** Most recent terminal event, so a returning page can recover its own receipt. */
  receipt?: SourceProgress
}

/** What to ask a person at a start. */
export interface SourceOffer {
  /** How many things a person who put the choice off has not brought. */
  left: number
  /** Not asked yet: what there is to choose from. */
  list?: SourceList
  /** Bridge was not used here before. */
  fresh?: boolean
  /** The transfer that goes on now: it was answered. */
  running?: SourceProgress
}

/** How far the one transfer is. It belongs to the program: every page hears of it. */
export interface SourceProgress {
  operation?: string
  source: SourceId
  done: number
  total: number
  /** What comes now, and how much of it is there (0 to 1). */
  name: string
  part?: number
  /** It has ended with this, or could not run at all. */
  result?: SourceTransfer
  error?: string
}

export interface SourceTransfer {
  /** Non-fatal notes, for example about cleanup or recording the import. */
  warning?: string
  /** These items changed. Require another choice rather than a blind retry. */
  review?: string[]
  brought: string[]
  failed: Array<{ key: string; name: string; error: string; detail?: string; partial?: true }>
}
