/** What the workspace host could not bring back after its start. */
export interface WorkspaceRecovery {
  skipped: number
  /** How many tabs each reason stopped. */
  reasons: Record<string, number>
  notices?: string[]
}

const NAMED = 3
const chats = (count: number): string => count === 1 ? '1 chat' : `${count} chats`

/** Undefined when nothing was lost. Folders that are gone are one line however many there are. */
export function recoveryMessage({ skipped, reasons, notices = [] }: WorkspaceRecovery): string | undefined {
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
    const more = folders.length - NAMED
    const names = folders.slice(0, NAMED).join(', ') + (more > 0 ? ` and ${more} more` : '')
    lines.unshift(`${chats(gone)}: the folder no longer exists (${names})`)
  }
  if (skipped > 0 && !lines.length) lines.push(chats(skipped))
  return [...lines, ...notices].join('\n') || undefined
}
