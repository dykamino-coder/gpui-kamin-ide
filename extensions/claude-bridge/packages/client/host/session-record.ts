// An open chat as a host remembers it, and the one way a remembered chat
// becomes a tab again. Every embedder keeps the open set where its platform
// keeps it: the browser host in its workspace file (workspace/src/
// session-state.ts), KaminIDE in the native session strip it does not own
// (extension/src/sessions-bridge.ts) and in the journal a replaced child
// reads back (extension/src/native-respawn-state.ts). What a remembered chat reopens as is decided here.
import type { AgentEngine } from '../session/engine-description.js'
import type { SessionTabs, TabConfig as ConnectionConfig, TabCreation as Creation } from './session-tabs.js'

export interface SessionRecord {
  /** The chat's project folder (absent: none is known). */
  cwd?: string
  /** Absent: the chat never had a conversation and starts a new one. */
  conversationId?: string
  /** The resumed chat's label until its own title arrives. */
  title?: string
  /** A field that is present (even undefined) replaces the base config's;
   *  an absent one keeps it. */
  engine?: AgentEngine
  model?: string
  effort?: string
  workspacePermission?: unknown
  permissionSelection?: unknown
}

/** The model and effort a chat runs with, as a host remembers them: the
 *  browser in its open set, KaminIDE in the native session's metadata. Only a
 *  short non-empty name is kept; anything else reopens on the profile's. */
export function sessionChoice(tab: { model?: unknown; effort?: unknown } | undefined): Pick<SessionRecord, 'model' | 'effort'> {
  const choice: Pick<SessionRecord, 'model' | 'effort'> = {}
  for (const key of ['model', 'effort'] as const) {
    const value = tab?.[key]
    if (typeof value === 'string' && value && value.length <= 256) choice[key] = value
  }
  return choice
}

/** An empty choice clears previous settings only after the first bind. */
export function choiceUpdate(kid: string | undefined, tab: Pick<SessionRecord, 'engine' | 'model' | 'effort'> | undefined, previous?: string) {
  if (!kid || !tab) return
  const choice = { ...sessionChoice(tab), ...(tab.engine ? { engine: tab.engine } : {}) }
  const key = `${kid}:${JSON.stringify(choice)}`
  if (previous === key || (!previous && !Object.keys(choice).length)) return
  return { key, ...choice }
}

/** The tab a remembered chat reopens as: its conversation resumed, or a new
 *  chat in its folder when it never had one. */
export function openSessionRecord(
  tabs: Pick<SessionTabs, 'createTab' | 'resumeSession'>,
  base: ConnectionConfig,
  record: SessionRecord,
  creation: Omit<Creation, 'workspacePermission' | 'permissionSelection'> = {},
): string {
  const config: ConnectionConfig = { ...base, cwd: record.cwd }
  for (const key of ['engine', 'model', 'effort'] as const) if (key in record) Object.assign(config, { [key]: record[key] })
  const opts: Creation = {
    ...creation,
    workspacePermission: record.workspacePermission,
    permissionSelection: record.permissionSelection,
  }
  return record.conversationId
    ? tabs.resumeSession({ ...config, conversationId: record.conversationId, sessionLabel: record.title }, opts)
    : tabs.createTab(config, opts)
}
