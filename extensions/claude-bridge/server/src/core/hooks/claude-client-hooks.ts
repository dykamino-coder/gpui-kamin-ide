// The hooks of the person's own settings, projects and plugins in a Claude chat.
//
// They live in the chat folder's .claude/settings.json: the CLI watches that
// file and takes a hook added or removed there into a running chat, while it
// reads --settings once, at launch. So a hook known at launch and one allowed
// later take the same path. The folder belongs to Bridge (SESSIONS_BASE), never
// to the project; Bridge's own hooks and those of the server's disk stay in
// --settings (session-settings.ts).
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { userConfigSnapshot } from '../pty/user-config-snapshot'
import type { PtySession } from '../types/pty'
import { queueConfigurationNotice } from './hook-notices'
import { rewriteClientHooksForCli } from './proxy-rewriter'
import { removeSessionHooks } from './registry'
import { mergeClaudeClientHooks } from './source-merger'
import type { HookSettings } from './types'

const settingsFile = (settingsDir: string) => path.join(settingsDir, '.claude', 'settings.json')

/** Whole or not at all: a CLI of this chat may be reading the file. */
export function writeChatSettings(settingsDir: string, settings: Record<string, unknown>): void {
  const file = settingsFile(settingsDir)
  const next = `${file}.${randomUUID()}.tmp`
  try {
    fs.writeFileSync(next, JSON.stringify(settings, null, 2))
    fs.renameSync(next, file)
  } finally {
    fs.rmSync(next, { force: true })
  }
}

/** For a CLI about to start. Its records are its own: an instance of this chat
 *  that is still ending (an engine switch and back) takes only its own away. */
export function launchClaudeClientHooks(...chat: Parameters<typeof claudeClientHooks>): { hooks?: HookSettings } {
  removeSessionHooks(chat[0], (hook) => hook.clientHook === true)
  return claudeClientHooks(...chat)
}

/** Registers the client's present hooks for the chat and returns the settings
 *  that make its CLI call them; those no longer allowed stop at once. */
function claudeClientHooks(
  sessionId: string,
  bearerHash: string,
  cwd: string | undefined,
  client?: Pick<PtySession, 'host' | 'launchConfig'>,
): { hooks?: HookSettings } {
  const { settings, plugins } = userConfigSnapshot(bearerHash, cwd)
  const merged = mergeClaudeClientHooks(cwd, settings, plugins)
  const sourceOf = (group: Parameters<typeof merged.sourceByMatcher.get>[0]) => merged.sourceByMatcher.get(group)!
  const hooks = rewriteClientHooksForCli(sessionId, merged.hooks, sourceOf, client)
  return Object.keys(hooks).length ? { hooks } : {}
}

/** The client's hooks changed: an open chat takes them without a restart. */
export function refreshClaudeClientHooks(session: PtySession): void {
  if (!session.bearerHash) return
  const { hooks } = claudeClientHooks(session.id, session.bearerHash, session.cwd, session)
  const file = settingsFile(session.settingsDir)
  try {
    if (!fs.existsSync(file)) return // the launch writes it
    const { hooks: current, ...others } = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>
    if (JSON.stringify(current) === JSON.stringify(hooks)) return
    writeChatSettings(session.settingsDir, { ...others, ...(hooks ? { hooks } : {}) })
  } catch (error) {
    queueConfigurationNotice(session, 'hooks (the change did not reach this chat; reopen it)', error)
  }
}
