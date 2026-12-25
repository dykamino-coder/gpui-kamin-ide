// Bridge's settings layout is also needed by the dashboard without loading PTY drivers.
import os from 'node:os'
import path from 'node:path'

export const SESSIONS_BASE = path.join(os.homedir(), '.claude', 'bridge-sessions')

/**
 * Convert a user path like "C:\Users\alice\Projects\my-app" into a safe dir name suffix.
 * Result: "C_Users_alice_Projects_my-app" (truncated to 80 chars max).
 */
export function sanitizeDirName(userPath: string): string {
  return userPath
    .replace(/^[A-Za-z]:/, (m) => m.charAt(0)) // C: → C
    .replace(/[\\/:*?"<>|]+/g, '_') // unsafe chars → underscore
    .replace(/_+/g, '_') // collapse multiple underscores
    .replace(/^_|_$/g, '') // trim leading/trailing underscores
    .slice(0, 80)
}

/** The session's plugins, beside its other files (session-plugin-generation.ts). */
export const SESSION_PLUGINS = '.bridge-plugins'
