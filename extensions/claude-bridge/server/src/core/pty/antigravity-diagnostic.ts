// The diagnostic journal of an Antigravity session: categories only (and the
// CLI's own question text), never the user's text, tool arguments or sign-in
// URLs. Writing it is best effort: a full disk or a removed session folder
// must not break the launch or the projection the line describes.
import fs from 'fs'
import path from 'path'

export const ANTIGRAVITY_DIAGNOSTIC_FILE = 'antigravity-diagnostic.jsonl'

/** Appends one line; false when it could not be written. Never throws. */
export function appendAntigravityDiagnostic(
  settingsDir: string,
  reason: string,
  detail: Record<string, string> = {},
): boolean {
  try {
    fs.appendFileSync(
      path.join(settingsDir, ANTIGRAVITY_DIAGNOSTIC_FILE),
      `${JSON.stringify({ at: new Date().toISOString(), reason, ...detail })}\n`,
      { mode: 0o600 },
    )
    return true
  } catch {
    return false
  }
}
