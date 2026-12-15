import { randomUUID } from 'node:crypto'
import { check } from './report.mjs'
import { changeModel, configuredModel } from './attachments-settings.mjs'
import { poll } from './resources.mjs'

const tab = (page, id) => page.getByRole('tablist', { name: 'Open sessions', exact: true })
  .locator('[data-tab-id="' + id + '"]')

async function saved(page, id, text, conversationId) {
  return page.evaluate(async ({ id, text, conversationId }) => {
    const b = window.kaminBridge
    const entry = (await b.listTabs()).find(t => t.id === id)
    if (!entry || entry.conversationId !== conversationId || await b.getActiveTab() !== id) return false
    const pinned = (await b.restoreTabsState()).some(t => t.id === id && t.pinned)
    const draft = await b.invoke('workspace:draft:get', id)
    return pinned && draft?.value?.text === text && document.querySelector('#prompt-input')?.value === text
  }, { id, text, conversationId })
}

export async function verifySession(request, origin) {
  const session = await request.get(origin + '/auth/session', { maxRedirects: 0 })
  try {
    check(session.ok() && (await session.json()).authenticated === true && !Object.hasOwn(session.headers(), 'set-cookie'), 'RESTART_SESSION')
  } finally { await session.dispose() }
}

// The caller supplies a new page after replacing the host. Never accept a
// surviving DOM, or a restored input without matching host-side state.
export async function verifyRestart(page, id, { owned, context, root, open }) {
  const marker = randomUUID()
  const path = root + '/' + marker + '.txt'
  await owned.write(path, marker)
  const text = 'Черновик после перезапуска ' + randomUUID()
  check(typeof id === 'string' && id.length > 0, 'RESTART_ACTIVE_SESSION')
  let conversationId
  await poll(async () => {
    conversationId = await page.evaluate(async id =>
      (await window.kaminBridge.listTabs()).find(t => t.id === id)?.conversationId, id)
    return !!conversationId && await page.evaluate(() => window.kaminBridge.getActiveTab()) === id
  }, { code: 'RESTART_CONVERSATION' })
  await tab(page, id).getByRole('button', { name: 'Pin tab', exact: true }).press('Enter')
  await page.locator('[data-workspace-draft="saved"]').waitFor()
  await page.locator('#prompt-input').fill(text)
  await poll(() => saved(page, id, text, conversationId), { code: 'RESTART_PRECONDITION' })
  const model = await changeModel(page)
  await page.close()
  await owned.recreate()
  check(await owned.read(path) === marker, 'RESTART_PROJECT_FILE')
  // Check the original session before any navigation can trigger auto-login.
  await verifySession(context.request, owned.origin)
  const next = await open()
  check(next !== page && page.isClosed(), 'RESTART_FRESH_DOCUMENT')
  await tab(next, id).getByRole('button', { name: 'Unpin tab', exact: true }).waitFor()
  await poll(() => saved(next, id, text, conversationId), { code: 'RESTART_RESTORED_STATE' })
  check(await configuredModel(next) === model, 'RESTART_SETTING')
  return next
}
