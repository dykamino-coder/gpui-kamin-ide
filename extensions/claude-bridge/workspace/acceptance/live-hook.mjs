import { check } from './report.mjs'
import { poll } from './resources.mjs'
import { complete, newTab, raw, transcript, turn, used } from './browser.mjs'

export async function verifyHook({ page, owned }, nonce, target) {
  const event = 'PostToolUse'
  const matcher = '.*Bash$'
  const marker = '/workspace/bridgeweb-acc-hook'
  const command = `printf '${nonce}\\n' >> ${marker}`
  const handler = { type: 'command', host: 'local', command }
  const match = h => h.type === 'command' && h.host === 'local' && h.command === command
  const index = async () => {
    const { hooks } = await raw(page, 'hooksList')
    return hooks[event]?.findIndex(g => g.matcher === matcher && g.hooks.length === 1 && match(g.hooks[0])) ?? -1
  }
  const literal = ' ' + nonce + ' $HOME & '
  const tested = await raw(page, 'hooksTest', { event, handler: { ...handler, command: 'node',
    args: ['-e', 'console.log(JSON.stringify(process.argv.slice(1)))', literal, ''], timeout: 5 } })
  check(tested.ok && tested.effectiveHost === 'local' && tested.result.exitCode === 0 &&
    tested.result.stdout.trim() === JSON.stringify([literal, '']), 'HOOK_LITERAL_ARGS')
  check((await raw(page, 'hooksSave', { event, matcher, handler })).ok, 'HOOK_CONFIG')
  try {
    const i = await index()
    const all = await raw(page, 'hooksListAll', '/workspace')
    check(i >= 0 && all.hooks.some(h => h.source.kind === 'user' && h.event === event &&
      h.matcherIdx === i && h.matcher === matcher && match(h.handler)), 'HOOK_SAVED')
    // A newly launched session must own the execution recorded in the log.
    const tab = await newTab(page, 'bypassPermissions', undefined, target)
    await turn(page, `Use Bash to run printf 'hook-trigger\\n'. When finished reply with exactly ${nonce}:ok.`)
    const t = await transcript(page, nonce)
    complete(t, target ? { target } : {})
    used(t, 'Bash')
    await poll(async () => (await owned.read(marker)).split('\n').includes(nonce), { code: 'HOOK_BYTES' })
    const session = (await raw(page, 'listTabs')).find(row => row.id === tab)?.sessionId
    check(!!session, 'HOOK_SESSION')
    const active = (await raw(page, 'hooksActive', session)).hooks.find(h => h.event === event &&
      h.source.kind === 'user' && h.effectiveHost === 'local' && h.matcher === matcher && match(h.handler))
    check(!!active?.id, 'HOOK_ACTIVE')
    await poll(async () => (await raw(page, 'hooksGetLog', 100)).entries.some(e =>
      e.sessionId === session && e.hookId === active.id && e.event === event && e.exitCode === 0 &&
      e.effectiveHost === 'local' && e.source.kind === 'user'), { timeout: 5000, code: 'HOOK_LOG' })
    return 'hook-local-lifecycle'
  } finally {
    const i = await index()
    check(i >= 0 && (await raw(page, 'hooksDelete', event, i, 0)).ok && await index() === -1, 'HOOK_DELETE')
  }
}
