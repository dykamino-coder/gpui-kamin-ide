import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import headless from '@xterm/headless'
import { devCli } from '../../pty/dev-cli'
import { loadNodePty, ownPty } from '../../pty/pty-lifetime'
import { injectProxyEnv } from '../../config/settings'
import { emptyPlanUsage, combinePlanUsage, parseStatusline, parseUsageScreen } from './plan-usage'
import { createUsageProbe, quoteCaptureArgument } from './usage-statusline'
import type { PlanUsageData } from '../../../shared/plan-usage'
import { captureControlUsage } from './usage-control'
import { registeredTimers } from '../../utils/registered-timers'

const { clearTimeout, setTimeout } = registeredTimers('core.server.utils.usage-capture')

export type UsageData = PlanUsageData
const CACHE_TTL_MS = 30_000
const MAX_CAPTURE_BYTES = 1024 * 1024
let cachedUsage: UsageData | null = null
let cacheTime = 0
let inFlight: Promise<UsageData> | null = null

function findClaude(): string {
  if (process.platform !== 'win32') return 'claude'
  const command = path.join(process.env.APPDATA || '', 'npm', 'claude.cmd')
  return fs.existsSync(command) ? command : 'claude.cmd'
}
async function captureSnapshot(): Promise<UsageData> {
  const attemptedAt = new Date().toISOString()
  // Validate the checkout-only fake before starting either production path.
  let developmentCli
  try {
    developmentCli = devCli()
  } catch {
    return combinePlanUsage(emptyPlanUsage('capture-error', attemptedAt), null, cachedUsage)
  }
  const env: Record<string, string> = {}
  for (const [name, value] of Object.entries(process.env))
    if (value !== undefined && name !== 'CLAUDECODE') env[name] = value
  injectProxyEnv(env)
  if (!developmentCli) {
    try {
      return combinePlanUsage(await captureControlUsage(findClaude(), env), null, cachedUsage)
    } catch {
      // Compatibility for CLIs predating get_usage; the bounded TUI probe
      // still reports missing/stale windows and uncertain reset labels.
    }
  }
  const probe = await createUsageProbe()
  const terminal = new headless.Terminal({ cols: 120, rows: 80, scrollback: 0, allowProposedApi: true })
  let stop = () => {}
  try {
    const pty = await loadNodePty()
    // The guarded checkout-only path shares the capture pipeline. An invalid
    // fake configuration must fail closed, never fall back to an installed CLI.
    const command = `${quoteCaptureArgument(findClaude())} --dangerously-skip-permissions --settings ${quoteCaptureArgument(probe.settings)} /usage`
    const shell = process.platform === 'win32' ? 'cmd.exe' : 'bash'
    const args = process.platform === 'win32' ? ['/d', '/v:off', '/s', '/c', command] : ['-lc', `exec ${command}`]
    const proc = ownPty(
      pty.spawn(
        developmentCli?.command ?? shell,
        developmentCli
          ? [...developmentCli.prefix, '--dangerously-skip-permissions', '--settings', probe.settings, '/usage']
          : args,
        { name: 'xterm-256color', cols: 120, rows: 80, cwd: os.homedir(), env },
      ),
    )
    let stopped = false
    stop = () => {
      if (stopped) return
      stopped = true
      try {
        proc.kill()
      } catch {
        /* already exited */
      }
    }
    return await new Promise<UsageData>((resolve) => {
      let done = false
      let bytes = 0
      let limited = false
      let observedAt = attemptedAt
      let renderTimer: ReturnType<typeof setTimeout> | undefined
      let settled: ReturnType<typeof setTimeout> | undefined
      const screen = () => {
        const lines: string[] = []
        for (let row = 0; row < terminal.rows; row++)
          lines.push(terminal.buffer.active.getLine(row)?.translateToString(true) ?? '')
        return lines.join('\n')
      }
      let dataSub: { dispose(): void } | undefined
      let exitSub: { dispose(): void } | undefined
      const finish = (reason?: string) => {
        if (done) return
        done = true
        if (renderTimer) clearTimeout(renderTimer)
        clearTimeout(settled)
        try {
          dataSub?.dispose()
        } catch {
          /* best effort */
        }
        try {
          exitSub?.dispose()
        } catch {
          /* best effort */
        }
        stop()
        terminal.write('', () => {
          const result = parseUsageScreen(screen(), observedAt)
          result.attemptedAt = attemptedAt
          result.diagnostics.outputLimited = limited
          if (reason && (reason !== 'capture-timeout' || !result.windows.length)) result.reason = reason
          if (!result.windows.length && !reason) result.reason = 'Claude usage request returned no readable response'
          void probe
            .read()
            .then((structured) => resolve(combinePlanUsage(result, structured, cachedUsage)))
            .catch(() => resolve(combinePlanUsage(emptyPlanUsage('capture-error', attemptedAt), null, cachedUsage)))
        })
      }
      dataSub = proc.onData((chunk: string) => {
        if (done) return
        bytes += Buffer.byteLength(chunk)
        if (bytes > MAX_CAPTURE_BYTES) {
          limited = true
          finish('output-limit')
          return
        }
        observedAt = new Date().toISOString()
        const revision = bytes
        clearTimeout(settled)
        terminal.write(chunk, () => {
          if (done || revision !== bytes) return
          settled = setTimeout(async () => {
            const visible = screen()
            if (!/^\s*Esc to cancel\s*$/im.test(visible)) return
            const { windows } = parseUsageScreen(visible, observedAt)
            if (!['five_hour', 'seven_day'].every((id) => windows.some((w) => w.id === id && w.resetText))) return
            // A real CLI may publish precise reset epochs after the TUI paints.
            // The deterministic development fixture has no statusline child.
            if (!developmentCli && parseStatusline(await probe.read()).windows.length !== 2) return
            if (!done && revision === bytes) finish()
          }, 350)
        })
      })
      exitSub = proc.onExit((event) => {
        stopped = true
        finish(event?.exitCode ? `Claude usage CLI exited with code ${event.exitCode}` : undefined)
      })
      renderTimer = setTimeout(() => finish('capture-timeout'), 8000)
    })
  } catch {
    return combinePlanUsage(emptyPlanUsage('capture-error', attemptedAt), null, cachedUsage)
  } finally {
    stop()
    terminal.dispose()
    await probe.cleanup()
  }
}

export async function captureUsage(forceRefresh = false): Promise<UsageData> {
  if (!forceRefresh && cachedUsage && Date.now() - cacheTime < CACHE_TTL_MS) return structuredClone(cachedUsage)
  if (!inFlight) {
    inFlight = captureSnapshot()
      .catch(() => combinePlanUsage(emptyPlanUsage('capture-error'), null, cachedUsage))
      .then((data) => {
        cachedUsage = data
        cacheTime = Date.now()
        return data
      })
      .finally(() => {
        inFlight = null
      })
  }
  return structuredClone(await inFlight)
}
