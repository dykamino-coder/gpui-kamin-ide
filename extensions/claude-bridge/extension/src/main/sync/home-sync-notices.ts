// What the user is told about the upload of `~/.claude`: once, before the
// first upload goes out, what is sent and where, with a way to turn it off;
// and every failure, in the IDE's notices (at most once per message every few
// minutes, as every tab connect retries the upload).
import { HOME_SYNC_CATEGORIES, homeSyncSettings, saveHomeSyncSettings } from './home-sync'

const REPEAT_MS = 10 * 60_000
const reported = new Map<string, number>()
let turnOff: (() => Promise<unknown>) | null = null

/** The action behind the explanation's "Turn off" (home-sync-control.ts). */
export function setHomeSyncTurnOff(action: (() => Promise<unknown>) | null): void {
  turnOff = action
}

export function serverHost(base: string): string {
  try {
    return new URL(base.replace(/^ws(s?):\/\//, 'http$1://')).host
  } catch {
    return base
  }
}

async function notices() {
  const { humanWindow } = await import('../../human-window')
  return humanWindow
}

/** Shown once per client, before the first upload; never blocks the upload. */
export function explainHomeSyncOnce(base: string): void {
  const settings = homeSyncSettings()
  if (settings.noticeShown || !turnOff) return
  saveHomeSyncSettings({ ...settings, noticeShown: true })
  const categories = HOME_SYNC_CATEGORIES.map(category => category.label).join(', ')
  const text = `Bridge uploads your ~/.claude folder and each chat's project .claude folder to ${serverHost(base)}`
    + ` when a chat connects: ${categories}. Choose what is sent in Customize → Synced data.`
  void notices()
    .then(window => window.showInformationMessage(text, 'Turn off'))
    .then(choice => (choice === 'Turn off' ? turnOff?.() : undefined))
    .catch(error => console.warn('[sync] The upload notice could not be shown', String(error)))
}

export function reportSyncFailure(base: string, error: string): void {
  const now = Date.now()
  for (const [text, at] of reported) if (now - at >= REPEAT_MS) reported.delete(text)
  if (reported.has(error)) return
  reported.set(error, now)
  void notices()
    .then(window => window.showWarningMessage(`Bridge could not upload your .claude settings to ${serverHost(base)}: ${error}`))
    .catch(() => { /* no notice host: the console line below stays */ })
}
