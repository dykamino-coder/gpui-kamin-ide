/** Whose folder a plugin, a skill or a connector comes from. Bridge writes only its own. */
export type ExtensionSource = 'bridge' | 'claude'

/** Another program, whose things a person can bring into Bridge. */
export type SourceId = Exclude<ExtensionSource, 'bridge'>

export type SourceItemKind =
  | 'plugin' | 'marketplace' | 'hook' | 'skill' | 'command' | 'agent' | 'rule' | 'connector' | 'sign-in' | 'instructions' | 'setting'

/** Compared with what was brought last:
 *  - `new`: not in Bridge, and never was brought;
 *  - `changed`: changed there only;
 *  - `both`: different there and here, a transfer replaces Bridge's own;
 *  - `kept`: changed in Bridge only;
 *  - `removed`: was brought and then removed in Bridge;
 *  - `same`: nothing to bring. */
export type SourceItemState = 'new' | 'changed' | 'both' | 'kept' | 'removed' | 'same'

export interface SourceItem {
  /** `<kind>/<name in the source>`. */
  key: string
  kind: SourceItemKind
  name: string
  state: SourceItemState
  /** What it is, in one line. */
  description?: string
  /** Keys of the items it does not work without. */
  needs?: string[]
  /** Something in it leads into the folder of the source, and goes on doing so after a transfer. */
  leadsBack?: boolean
  /** Turned off in the source. */
  off?: boolean
  /** The other program's sign-in is not brought: the person signs in again. */
  signInAgain?: boolean
  /** Why its last transfer failed. */
  error?: string
}

export interface SourceList {
  source: SourceId
  items: SourceItem[]
  /** Files that could not be read: what is in them is not in the list. */
  unreadable: Array<{ file: string; error: string }>
}

export interface SourceProgress { source: SourceId; done: number; total: number; name: string }

export interface SourceTransfer {
  brought: string[]
  failed: Array<{ key: string; name: string; error: string }>
}
