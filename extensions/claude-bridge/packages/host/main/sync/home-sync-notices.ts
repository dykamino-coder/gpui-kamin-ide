// What the user is told about the upload of `~/.kbridge`: once, before the
// first upload goes out, what is sent, where, and where to turn it off (a plain
// notice: in the browser host a notice with buttons is a modal dialog); and
// every failure, in the IDE's notices (at most once per message every few
// minutes, as every tab connect retries the upload).
import { HOME_SYNC_CATEGORIES, homeSyncSettings, saveHomeSyncSettings } from './home-sync'

const REPEAT_MS = 10 * 60_000
const reported = new Map<string, number>()
let bound = false

/** The user is told about the upload (home-sync-control.ts). */
export function setHomeSyncBound(value: boolean): void {
  bound = value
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
  if (settings.noticeShown || !bound) return
  saveHomeSyncSettings({ ...settings, noticeShown: true })
  const categories = HOME_SYNC_CATEGORIES.map(category => category.label).join(', ')
  const text = `When a chat connects, Bridge sends to ${serverHost(base)} from your ~/.kbridge folder and from the project: ${categories}.`
    + ' Keys and sign-ins of Bridge stay on this computer.'
    + ` Turn it off or choose what is sent in Customize → Synced data.`
  void notices()
    .then(window => window.showInformationMessage(text))
    .catch(error => console.warn('[sync] The upload notice could not be shown', String(error)))
}

export function reportSyncFailure(base: string, error: string): void {
  reportSyncWarning(`Bridge could not upload your settings to ${serverHost(base)}: ${error}`)
}

export function reportSyncWarning(error: string): void {
  if (!bound) return
  const now = Date.now()
  for (const [text, at] of reported) if (now - at >= REPEAT_MS) reported.delete(text)
  if (reported.has(error)) return
  reported.set(error, now)
  void notices()
    .then(window => window.showWarningMessage(error))
    .catch(() => { /* no notice host: the console line below stays */ })
}
