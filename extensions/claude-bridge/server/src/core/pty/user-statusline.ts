// The user's own status line (Claude Code `statusLine` of their settings).
//
// The CLI runs in the container, the user's command lives on their machine.
// Bridge's status-line script (session-statusline.ts) keeps what the chat needs
// and then relays the CLI's snapshot here; the command runs on the client the
// way a local hook does, and its output goes back to the CLI, which shows it in
// the Console exactly as a native session would.
import fs from 'fs'
import type { PtySession } from '../types/pty'
import { runClientCommand } from '../hooks/dispatcher'

/** The route's event name for the relay (hooks/routes.ts). */
export const USER_STATUSLINE_EVENT = 'StatusLine'
/** A status line is drawn between turns: a slow command is dropped, not waited for. */
const TIMEOUT_MS = 5000
const MAX_OUTPUT = 8192

export interface UserStatusLine {
  command: string
  padding?: number
}

/** The declared status line; later files win (user settings, then the project's). */
export function readUserStatusLine(settingsFiles: readonly string[]): UserStatusLine | undefined {
  let found: UserStatusLine | undefined
  for (const file of settingsFiles) {
    let value: unknown
    try {
      value = (JSON.parse(fs.readFileSync(file, 'utf8')) as { statusLine?: unknown }).statusLine
    } catch {
      continue // absent or unreadable settings declare nothing
    }
    if (!value || typeof value !== 'object') continue
    const line = value as { type?: unknown; command?: unknown; padding?: unknown }
    if (line.type !== 'command' || typeof line.command !== 'string' || !line.command.trim()) continue
    found = {
      command: line.command,
      ...(typeof line.padding === 'number' && Number.isFinite(line.padding) ? { padding: line.padding } : {}),
    }
  }
  return found
}

const declared = new Map<string, UserStatusLine>()
const running = new WeakMap<PtySession, Promise<string>>()
const shown = new WeakMap<PtySession, string>()

/** What this session's launch found in the user's settings (undefined: none). */
export function declareUserStatusLine(sessionId: string, line: UserStatusLine | undefined): void {
  if (line) declared.set(sessionId, line)
  else declared.delete(sessionId)
}

export function forgetUserStatusLine(sessionId: string): void {
  declared.delete(sessionId)
}

/** The snapshot as the user's machine should see it: the CLI's working
 *  directory is a container path, the user's project is `session.cwd`. */
function clientSnapshot(session: PtySession, snapshot: Record<string, unknown>): Record<string, unknown> {
  if (!session.cwd) return snapshot
  const workspace = snapshot.workspace
  return {
    ...snapshot,
    cwd: session.cwd,
    ...(workspace && typeof workspace === 'object' && !Array.isArray(workspace)
      ? { workspace: { ...workspace, current_dir: session.cwd, project_dir: session.cwd } }
      : {}),
  }
}

/** Run the user's status line for this snapshot and return what it printed.
 *  One run at a time: a snapshot that arrives during a run gets that run's
 *  line. Without a client the last line stays. Never throws. */
export function runUserStatusLine(session: PtySession, snapshot: Record<string, unknown>): Promise<string> {
  const line = declared.get(session.id)
  if (!line) return Promise.resolve('')
  const ws = session.ws
  if (!ws || ws.readyState !== 1) return Promise.resolve(shown.get(session) ?? '')
  const current = running.get(session)
  if (current) return current
  const run = runClientCommand(
    session.id,
    ws,
    line.command,
    clientSnapshot(session, snapshot),
    TIMEOUT_MS,
    USER_STATUSLINE_EVENT,
  )
    .then((result) => {
      const text = result.exitCode === 0 ? result.stdout.slice(0, MAX_OUTPUT) : ''
      shown.set(session, text)
      return text
    })
    .catch(() => '')
    .finally(() => running.delete(session))
  running.set(session, run)
  return run
}
