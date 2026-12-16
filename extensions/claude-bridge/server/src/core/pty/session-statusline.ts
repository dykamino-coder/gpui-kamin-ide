// Live subscription limits and context fill for a running chat session.
//
// Claude Code runs the configured status-line command with a JSON snapshot on
// stdin after assistant messages, mode changes and rate-limit window rollovers
// (https://code.claude.com/docs/en/statusline). `rate_limits.five_hour` and
// `rate_limits.seven_day` (2.1.80+; claude.ai Pro/Max, after the first API
// response) carry `used_percentage` and `resets_at`; `context_window`
// carries `total_input_tokens` and `context_window_size`. Since 2.1.336,
// `used_percentage` is relative to the auto-compact window, so derive the
// full-window context fill from tokens instead (Bridge applies its own threshold).
//
// The session's settings.json declares a status-line command that keeps only
// those fields and writes them atomically next to the settings; the server
// watches that file and pushes `session:usage` over the session's WebSocket.
// The child needs no network and no credential, and the raw snapshot (paths,
// session ids, cost) never leaves the container. Window parsing is shared
// with the dashboard plan-usage view (BR-20) via `parseStatusline`.

import fs from 'fs'
import { observeNativeWindow } from '../engine/native-capacity'
import path from 'path'

import { debugLog, warnLog } from '../logging'
import { quoteCaptureArgument } from '../server/utils/usage-statusline'
import { sendToClient } from './session-io'
import { currentAccountLimits, onAccountLimitsChanged, recordAccountLimits } from './account-limits'
import type { PtySession } from '../types/pty'
import { parseSessionStatus, type SessionUsage } from './session-statusline-snapshot'
import { registeredTimers } from '../utils/registered-timers'

const { clearTimeout, setTimeout } = registeredTimers('core.pty.session-statusline')
export { parseSessionStatus, type SessionUsage, type SessionUsageWindow } from './session-statusline-snapshot'

export const STATUSLINE_SCRIPT_NAME = 'bridge-statusline.cjs'
export const STATUSLINE_RESULT_NAME = 'bridge-statusline.json'
const MAX_RESULT_BYTES = 4096

const SCRIPT = String.raw`
const fs = require('node:fs');
let input = ''; let bytes = 0;
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => { bytes += Buffer.byteLength(chunk); if (bytes <= 262144) input += chunk; });
process.stdin.on('end', () => {
  if (bytes > 262144) return;
  try {
    const data = JSON.parse(input);
    const pct = v => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100;
    const rate_limits = {};
    for (const name of ['five_hour', 'seven_day']) {
      const value = data.rate_limits && data.rate_limits[name];
      if (value && pct(value.used_percentage) && Number.isSafeInteger(value.resets_at) && value.resets_at > 0 && value.resets_at <= 253402300799)
        rate_limits[name] = { used_percentage: value.used_percentage, resets_at: value.resets_at };
    }
    const cw = data.context_window || {};
    const size = Number.isSafeInteger(cw.context_window_size) && cw.context_window_size > 0 ? cw.context_window_size : null;
    const tokens = cw.total_input_tokens;
    const context = {
      used_percentage: size !== null && Number.isSafeInteger(tokens) && tokens >= 0 && tokens <= size ? tokens / size * 100 : null,
      tokens: size !== null && Number.isSafeInteger(tokens) && tokens >= 0 && tokens <= size ? tokens : null,
      size,
    };
    const word = v => typeof v === 'string' && /^[A-Za-z0-9._:@/\[\]-]{1,160}$/.test(v) ? v : null;
    const version = typeof data.version === 'string' && /^\d+\.\d+\.\d+(?:[-+][\w.-]{1,32})?$/.test(data.version) ? data.version : null;
    const result = JSON.stringify({
      observedAt: new Date().toISOString(), version, rate_limits, context,
      model: word(data.model && data.model.id), effort: word(data.effort && data.effort.level),
    });
    const target = process.argv[2]; const temp = target + '.' + process.pid + '.tmp';
    fs.writeFileSync(temp, result, { mode: 0o600 }); fs.renameSync(temp, target);
  } catch { /* never echo stdin, paths or errors */ }
  // The user's own status line runs on their machine: hand the snapshot to the
  // session's relay and print what their command printed. Anything else prints
  // nothing, so a broken relay leaves an empty line, never an error text.
  const relay = process.argv[3]; const key = process.env.CLAUDE_BRIDGE_HOOK_TOKEN;
  if (!relay || !key) return;
  try {
    const q = require('node:http').request(relay, { method: 'POST', agent: false, timeout: 7000,
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key, 'X-Bridge-Hook-Relay': 'command' } }, s => {
      let text = ''; s.setEncoding('utf8');
      s.on('data', chunk => { if (text.length < 65536) text += chunk; });
      s.on('error', () => {});
      s.on('end', () => {
        try {
          const out = JSON.parse(text).result;
          if (s.statusCode === 200 && out && typeof out.stdout === 'string') process.stdout.write(out.stdout);
        } catch { /* not an answer */ }
      });
    });
    q.on('timeout', () => q.destroy()); q.on('error', () => {}); q.end(input);
  } catch { /* no status line */ }
});
`

/** Write the per-session status-line script and return the `statusLine`
 *  setting that runs it with the Bridge's own Node. With `relayUrl` the script
 *  also shows the user's own status line (user-statusline.ts). */
export function writeStatusLineScript(
  claudeDir: string,
  relayUrl?: string,
  padding?: number,
): { type: 'command'; command: string; padding?: number } {
  const script = path.join(claudeDir, STATUSLINE_SCRIPT_NAME)
  const result = path.join(claudeDir, STATUSLINE_RESULT_NAME)
  fs.writeFileSync(script, SCRIPT, { mode: 0o600 })
  const command = [process.execPath, script, result, ...(relayUrl ? [relayUrl] : [])]
    .map((value) => quoteCaptureArgument(value))
    .join(' ')
  return { type: 'command', command, ...(padding === undefined ? {} : { padding }) }
}

const lastUsage = new WeakMap<PtySession, SessionUsage>()
/** Live watchers: the session's own last snapshot (before the account merge)
 *  and the dedupe key of what was last sent. */
const watched = new Map<PtySession, { own: SessionUsage | null; key: string }>()

export function sessionUsageMessage(session: PtySession, usage: SessionUsage): Record<string, unknown> {
  return { type: 'session:usage', sessionId: session.id, usage }
}

/** Re-send the latest snapshot to a client that (re)attached. */
export function resendSessionUsage(session: PtySession): void {
  const usage = lastUsage.get(session)
  if (usage) sendToClient(session.ws, sessionUsageMessage(session, withAccountLimits(usage)))
}

/** Keep session context local, but use the freshest unexpired account limits. */
export function withAccountLimits(own: SessionUsage, now: number = Date.now()): SessionUsage {
  const account = currentAccountLimits(now)
  if (!account || Date.parse(own.observedAt) >= Date.parse(account.observedAt)) {
    const windows = own.windows.filter((w) => !w.resetsAt || Date.parse(w.resetsAt) > now)
    if (windows.length) return { ...own, windows, limitsObservedAt: own.observedAt }
  }
  return { ...own, windows: account?.windows ?? [], limitsObservedAt: account?.observedAt ?? null }
}

function emit(session: PtySession, state: { own: SessionUsage | null; key: string }): void {
  if (!state.own) return
  const usage = withAccountLimits(state.own)
  // Timestamps alone never re-send: the row would only flicker.
  const { observedAt: _observedAt, limitsObservedAt: _limitsObservedAt, ...comparable } = usage
  const key = JSON.stringify(comparable)
  lastUsage.set(session, state.own)
  if (key === state.key) return
  state.key = key
  sendToClient(session.ws, sessionUsageMessage(session, usage))
}

onAccountLimitsChanged(() => {
  for (const [session, state] of watched) emit(session, state)
})

/** Read the result file once and push it when it changed. Exported for tests. */
export function readSessionStatus(
  session: PtySession,
  resultPath: string,
  state: { own: SessionUsage | null; key: string },
): void {
  let text: string
  try {
    if (fs.statSync(resultPath).size > MAX_RESULT_BYTES) return
    text = fs.readFileSync(resultPath, 'utf8')
  } catch {
    return
  }
  let usage: SessionUsage | null
  try {
    usage = parseSessionStatus(JSON.parse(text))
  } catch {
    return
  }
  if (!usage) return
  observeNativeWindow('claude', usage.model, usage.contextWindowSize)
  state.own = usage
  // Fresh windows from this CLI update every session of the account; the
  // listener above then re-emits this session too (dedupe keeps it single).
  if (usage.windows.length > 0) recordAccountLimits(usage.windows, usage.observedAt)
  emit(session, state)
}

/** Watch the session's status-line result file. */
export function watchSessionStatusLine(session: PtySession, claudeDir: string): { stop(): void } {
  const resultPath = path.join(claudeDir, STATUSLINE_RESULT_NAME)
  const state: { own: SessionUsage | null; key: string } = { own: null, key: '' }
  watched.set(session, state)
  let timer: ReturnType<typeof setTimeout> | null = null
  let watcher: fs.FSWatcher | null = null
  const schedule = (): void => {
    if (timer) return
    timer = setTimeout(() => {
      timer = null
      readSessionStatus(session, resultPath, state)
    }, 50)
  }
  try {
    watcher = fs.watch(claudeDir, (_event, file) => {
      if (!file || String(file) === STATUSLINE_RESULT_NAME) schedule()
    })
    watcher.on('error', (error) =>
      warnLog('Status-line watcher failed', { sessionId: session.id, error: String(error) }),
    )
  } catch (error) {
    warnLog('Status-line watcher unavailable', { sessionId: session.id, error: String(error) })
  }
  // A resumed session's directory may already hold the last snapshot.
  schedule()
  debugLog('Status-line watcher started', { sessionId: session.id })
  return {
    stop(): void {
      if (timer) clearTimeout(timer)
      timer = null
      watcher?.close()
      watcher = null
      watched.delete(session)
    },
  }
}
