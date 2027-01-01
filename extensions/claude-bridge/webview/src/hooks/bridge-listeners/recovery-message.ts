/** What the workspace host could not bring back after its start. */
export interface WorkspaceRecovery {
  skipped: number
  /** How many tabs each reason stopped. */
  reasons: Record<string, number>
  /** The chat each kept draft is in now, and why its own did not open. */
  drafts?: Record<string, string>
  notices?: string[]
}

/** Without the draft the person has on the screen: what stands beside it says all of this. */
function besides(shown: string | undefined, recovery: WorkspaceRecovery): WorkspaceRecovery {
  const { [shown ?? '']: reason, ...drafts } = recovery.drafts ?? {}
  if (reason === undefined) return recovery
  const { [reason]: count = 1, ...others } = recovery.reasons
  return { ...recovery, drafts, skipped: recovery.skipped - 1, reasons: count > 1 ? { ...others, [reason]: count - 1 } : others }
}

const NAMED = 3
/** A few of the names, in brackets. */
function among(names: readonly string[]): string {
  if (!names.length) return ''
  const more = names.length - NAMED
  return ` (${names.slice(0, NAMED).join(', ')}${more > 0 ? ` and ${more} more` : ''})`
}
const chats = (count: number): string => count === 1 ? '1 chat' : `${count} chats`

/** Undefined when nothing was lost. Folders that are gone are one line however many there are. */
export function recoveryMessage(recovery: WorkspaceRecovery, shown: string | undefined, nameOf: (chat: string) => string | undefined): string | undefined {
  const { skipped, reasons, drafts = {}, notices = [] } = besides(shown, recovery)
  const folders: string[] = []
  const lines: string[] = []
  let gone = 0
  for (const [reason, count] of Object.entries(reasons)) {
    const folder = /^ENOENT: .* '(.+)'$/.exec(reason)?.[1]
    if (folder) {
      gone += count
      folders.push(folder.split(/[\\/]/).pop() || folder)
    } else lines.push(`${chats(count)}: ${reason}`)
  }
  if (gone) {
    lines.unshift(`${chats(gone)}: the folder no longer exists${among(folders)}`)
  }
  if (skipped > 0 && !lines.length) lines.push(chats(skipped))
  const kept = Object.keys(drafts)
  if (kept.length) lines.push(`${kept.length === 1 ? 'An unsent draft is now in a new chat' : `${kept.length} unsent drafts are now in new chats`}${among(kept.flatMap(chat => nameOf(chat) ?? []))}`)
  return [...lines, ...notices].join('\n') || undefined
}
