import path from 'node:path'
import { ALLOWED_HOOKS_FILE } from '../pty/user-config-snapshot'
import type { HookSource } from './types'

/** Whose hooks a synced settings file holds; without a project they are the user's. */
export function syncedSource(file: string, projectPath: string | undefined): HookSource {
  if (!projectPath) return { kind: 'user', client: true }
  const allowed = path.basename(file) === ALLOWED_HOOKS_FILE
  return { kind: 'project', projectPath, client: true, ...(allowed && { allowed }) }
}
