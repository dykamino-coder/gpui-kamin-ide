import { check } from './report.mjs'
import { poll } from './resources.mjs'
import { raw, newTab, turn, complete, transcript } from './browser.mjs'

async function starts(page) {
  const { entries } = await raw(page, 'hooksGetLog', 100)
  return entries.filter(e => e.event === 'SessionStart')
}

export async function verifyStartupHook({ page, owned, metrics }, n) {
  const missing = `/workspace/missing-${n}.cjs`
  // Codex and Antigravity redact stderr in the audit log. Keep proof in the
  // disposable workspace and preserve the command's stderr and exit status.
  const proof = missing + '.log'
  const command = `node ${missing} 2>${proof}; status=$?; cat ${proof} >&2; exit $status`
  const previous = await starts(page)
  // Only the disposable client's user settings can authorize local commands.
  const saved = await raw(page, 'hooksSave', { event: 'SessionStart',
    handler: { type: 'command', host: 'local', command } })
  check(saved.ok, 'START_HOOK_CONFIG')
  try {
    const start = performance.now()
    await newTab(page)
    const send = performance.now()
    await turn(page, `Reply with exactly ${n}:ok. Do not use tools.`, () => {
      metrics.startupHook = { openMs: Math.round(send - start), entryMs: Math.round(performance.now() - send) }
    })
    complete(await transcript(page, n))
    const stderr = await owned.read(proof)
    check(stderr.includes('MODULE_NOT_FOUND') && stderr.includes(missing), 'START_HOOK_FILE')
    await poll(async () => {
      const failures = (await starts(page)).filter(e => !previous.some(p => p.sessionId === e.sessionId))
      if (!failures.length) return false
      const [e] = failures
      check(failures.length === 1 && e.source.kind === 'user' && e.effectiveHost === 'local' &&
        e.outcome === 'error' && e.exitCode === 1, 'START_HOOK_RESULT')
      metrics.startupHook.executionMs = e.durationMs
      return true
    }, { timeout: 5000, code: 'START_HOOK_MISSING' })
  } finally {
    const { hooks } = await raw(page, 'hooksList')
    const index = hooks.SessionStart?.findIndex(g => g.hooks.length === 1 && g.hooks[0].command === command)
    check(index >= 0 && (await raw(page, 'hooksDelete', 'SessionStart', index, 0)).ok, 'START_HOOK_DELETE')
  }
}
