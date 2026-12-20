import { randomUUID } from 'node:crypto'
import { complete, newTab, raw, ready, selectKnownTab, transcript, used } from './browser.mjs'
import { poll } from './resources.mjs'
import { check, CheckFailure } from './report.mjs'

// Match the original host request, even with multiple cards in the same tab.
// Never approve a shell command merely because it contains the marker path.
export async function permissionCard(page, id, command) {
  check(typeof id === 'string' && id.length > 0, 'PERMISSION_ID')
  const escaped = await page.evaluate(value => CSS.escape(value), id)
  const card = page.getByRole('group', { name: 'Permission for Bash', exact: true })
    .and(page.locator('[data-request-id="' + escaped + '"]'))
  try {
    await card.waitFor({ timeout: 15_000 })
    const expand = card.getByRole('button', { name: 'Show full input', exact: true })
    if (await expand.isVisible()) await expand.click({ timeout: 5000 })
    const input = JSON.parse(await card.locator('pre').textContent({ timeout: 5000 }))
    check(input.command === command && !input.run_in_background, 'PERMISSION_INPUT')
    return card
  } catch { throw new CheckFailure('PERMISSION_CARD') }
}

async function reopen(state, tab) {
  const { context, owned } = state
  check(context.pages().length === 1, 'SOLE_BROWSER_PAGE')
  await state.page.close()
  check(context.pages().length === 0, 'PERMISSION_OPEN_VIEW')
  check(!(await owned.read('/workspace/bridgeweb-acc-permission')), 'PERMISSION_EARLY_WRITE')
  state.page = await context.newPage()
  await ready(state.page, owned.origin)
  check((await raw(state.page, 'listTabs')).some(t => t.id === tab), 'PERMISSION_TAB')
  try {
    await selectKnownTab(state.page, tab, { pendingPermission: true })
  } catch { throw new CheckFailure('PERMISSION_BINDING') }
}

// A launch-mode change can replace the PTY. Never use the original session
// for the return trip, or treat a provisional selection as a running mode.
export async function verifyPermissionModes(page, tab) {
  const current = async () => (await raw(page, 'listTabs')).find(t => t.id === tab)
  const idle = () => page.evaluate(() => window.bridgeCmd.waitForIdle({ timeoutMs: 15000 }).then(() => true))
  await poll(async () => {
    const t = await current()
    return t?.status === 'connected' && t.sessionId && t.workspacePermission === 'ask' && !t.permissionPending
  }, { code: 'PERMISSION_INITIAL' })
  await idle()
  const initial = await current()
  const codex = initial.engine === 'codex'
  const field = codex ? 'codexCollaboration' : 'claudePermissions'
  check(initial[field]?.selected === 'default' && initial[field].available.includes('plan'), 'PERMISSION_MODES')
  await raw(page, 'changePermissionMode', tab, 'readOnly', randomUUID(), true)
  check((await current()).workspacePermission === 'ask', 'PERMISSION_STALE_SESSION')
  for (const mode of ['plan', 'default']) {
    const previous = await current()
    const policy = mode === 'plan' ? 'readOnly' : 'ask'
    if (codex) await raw(page, 'changeCodexCollaboration', tab, previous.sessionId, mode)
    else await raw(page, 'changePermissionMode', tab, policy, previous.sessionId)
    const confirmed = t => t?.status === 'connected' && t.sessionId && t.engine === initial.engine &&
      t[field]?.selected === mode && !t[field].reason && !t.permissionPending && t.workspacePermission === policy &&
      (initial.engine !== 'antigravity' || t.sessionId !== previous.sessionId)
    await poll(async () => confirmed(await current()), { code: 'PERMISSION_MODE_CONFIRM' })
    await idle()
    check(confirmed(await current()), 'PERMISSION_MODE_REVERTED')
  }
  return codex
}

export async function verifyPermission(state) {
  const { page, owned } = state
  const tab = await newTab(page, 'default')
  const codex = await verifyPermissionModes(page, tab)
  const n = `acceptance-${randomUUID()}`
  const command = `echo ${n} >> /workspace/bridgeweb-acc-permission`
  await page.evaluate(({ tab, command }) => {
    window.__acceptancePermission = undefined
    const stop = window.bridgeCmd.raw('onPermissionRequest', (id, req) => {
      if (id !== tab || window.__acceptancePermission) return
      window.__acceptancePermission = { tab: id, id: req.requestId,
        matches: req.toolName === 'Bash' && req.input?.command === command }
    })
    window.__acceptanceUnsubscribe = stop
  }, { tab, command })
  await page.evaluate(prompt => window.bridgeCmd.send(prompt, window.bridgeCmd.state().activeTabId),
    `Use Bash once to run this exact foreground command:\n${command}\nWhen finished reply with exactly ${n}:ok.`)
  await page.waitForFunction(() => !!window.__acceptancePermission, null, { timeout: 120_000 })
  const pending = await page.evaluate(() => window.__acceptancePermission)
  check(pending.matches && !(await owned.read('/workspace/bridgeweb-acc-permission')), 'PENDING_PERMISSION')
  await permissionCard(page, pending.id, command)
  await reopen(state, tab)
  await permissionCard(state.page, pending.id, command)
  await reopen(state, tab)
  const card = await permissionCard(state.page, pending.id, command)
  check(!(await owned.read('/workspace/bridgeweb-acc-permission')), 'PERMISSION_EARLY_WRITE')
  await state.page.evaluate(({ tab, id }) => {
    window.__resolved = 0
    window.__stopResolved = window.kaminBridge.onPermissionResolved((source, data) => {
      if (source === tab && data.requestId === id) window.__resolved++
    })
  }, pending)
  try {
    await card.getByRole('button', { name: 'Allow', exact: true }).click({ timeout: 10_000 })
    await card.waitFor({ state: 'hidden', timeout: 10_000 })
  } catch { throw new CheckFailure('PERMISSION_ALLOW_CLICK') }
  await state.page.evaluate(() => window.bridgeCmd.waitForIdle({ timeoutMs: 120_000 }))
  check((await owned.read('/workspace/bridgeweb-acc-permission')).trim() === n, 'PERMISSION_BYTES')
  const snapshot = await transcript(state.page, n)
  complete(snapshot, { code: 'PERMISSION_REHYDRATION' })
  used(snapshot, 'Bash')
  check(await state.page.evaluate(() => {
    window.__stopResolved()
    return window.__resolved === 1
  }), 'PERMISSION_RESOLUTION')
  return codex ? 'codex-plan-replay' : 'permission-mode-replay'
}
