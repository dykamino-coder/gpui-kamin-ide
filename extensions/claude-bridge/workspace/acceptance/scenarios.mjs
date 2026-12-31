import { readFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { check } from './report.mjs'
import { verifyPermission } from './permission.mjs'
import { hostRss, verifyReopens } from './retention.mjs'
import { pluginScenarios } from './live-plugins.mjs'
import { verifyHook } from './live-hook.mjs'
import { verifyStartupHook } from './startup-hook.mjs'
import { verifyNeighbours } from './neighbours.mjs'
import { verifySwitches } from './switches.mjs'
import { verifyMcpLifecycle } from './live-mcp.mjs'
import { verifyBackground } from './live-shells.mjs'
import { queueFollowUp, verifyRetry } from './delivery.mjs'
import { verifyAgents } from './live-agents.mjs'
import { verifyPeerServices } from './peer-services.mjs'
import { verifyFileServices } from './file-services.mjs'
import { openPeer, verifySharedState, verifyCatalog } from './shared-state.mjs'
import { verifyDisconnect } from './disconnect-shutdown.mjs'
import { verifyAttachmentSettings } from './attachments-settings.mjs'
import { writeTodos, readTodos } from './live-todos.mjs'
import { trackFiles, sequence } from './live-files.mjs'
import { verifyRestart } from './restart-persistence.mjs'
import { poll } from './resources.mjs'
import { closePrivateTabs, raw, ready, selectKnownTab, newTab, turn, transcript, complete, used, heap } from './browser.mjs'

const nonce = () => `acceptance-${randomUUID()}`
const finish = n => `When finished reply with exactly ${n}:ok.`
export function liveScenarios(state) {
  const { owned, context, metrics } = state
  const file = '/workspace/bridgeweb-acc-file.txt'
  return {
    async 'workspace-context'() {
      await owned.exec("require('fs').mkdirSync('/workspace/chosen-project')")
      const chats = []
      for (const [cwd, expected] of [['', '/workspace'], ['chosen-project', '/workspace/chosen-project']]) {
        const id = await newTab(state.page, 'bypassPermissions', cwd)
        const n = nonce()
        // Deliberately do not tell the model the host, cwd or an absolute path.
        await turn(state.page, `Проверь текущую рабочую папку командой pwd через Bash и запиши её вывод в относительный файл ${n}.txt. Прочитай этот файл инструментом Read. ${finish(n)}`)
        const t = await transcript(state.page, n)
        complete(t); used(t, 'Bash'); used(t, 'Read')
        check((await owned.read(`${expected}/${n}.txt`)).trim() === expected, 'CONTAINER_PROJECT_CWD')
        chats.push({ id, n, ids: t.ids })
      }
      const proof = await verifySwitches(state.page, chats, metrics)
      await verifyNeighbours(state)
      return proof
    },
    chat: () => verifyStartupHook(state, nonce()),
    async 'file-tools'() {
      const n = nonce()
      const before = 'alpha-' + n
      const after = 'beta-' + n
      const name = file.split('/').at(-1)
      const tab = await state.page.evaluate(() => window.bridgeCmd.state().activeTabId)
      metrics.fileTools = await trackFiles(state.page, { tab, file, before, after }, () =>
        turn(state.page, `Use only these six tool calls in order with absolute paths.
Write exactly ${before} followed by one newline into ${file}. Read that file.
Edit it with old_string="${before}" and new_string="${after}". Read it again.
Glob path="/workspace" pattern="${name}".
Grep path="/workspace" pattern="${after}" glob="${name}" output_mode="files_with_matches". ${finish(n)}`))
      const t = await transcript(state.page, n)
      complete(t)
      for (const tool of new Set(sequence)) used(t, tool)
      const expected = after + '\n'
      check(await owned.read(file) === expected, 'FILE_BYTES')
      const result = await raw(state.page, 'readFileAsBase64', file)
      check(result.ok && Buffer.from(result.base64, 'base64').equals(Buffer.from(expected)), 'BRIDGE_READ_BYTES')
      return 'file-roundtrip'
    },
    async bash() {
      const n = nonce()
      await turn(state.page, `Use Bash to run: printf 'bash-ok\\n' > /workspace/bridgeweb-acc-bash. ${finish(n)}`)
      const t = await transcript(state.page, n)
      complete(t); used(t, 'Bash')
      check((await owned.read('/workspace/bridgeweb-acc-bash')).trim() === 'bash-ok', 'BASH_BYTES')
      return verifyBackground(state)
    },
    async mcp() {
      await owned.write('/workspace/bridgeweb-acc-mcp.mjs', await readFile(new URL('./mcp-fixture.mjs', import.meta.url), 'utf8'))
      const server = await raw(state.page, 'addMcpServer', { name: 'acceptance', type: 'stdio',
        command: 'node', args: ['/workspace/bridgeweb-acc-mcp.mjs'], workingDirectory: '/workspace', enabled: true })
      check(typeof server.id === 'string' && server.id.length > 0, 'MCP_CONFIG')
      const configured = (await raw(state.page, 'getMcpServers')).filter(s => s.id === server.id)
      check(configured.length === 1 && configured[0].enabled && configured[0].name === 'acceptance' &&
        configured[0].args?.[0] === '/workspace/bridgeweb-acc-mcp.mjs', 'MCP_SAVED')
      const discovery = await raw(state.page, 'testMcpServer', server.id)
      check(discovery.ok && discovery.tools.includes('acceptance_record'), 'MCP_DISCOVERY')
      await newTab(state.page)
      const n = nonce()
      await turn(state.page, `Find and call the acceptance MCP server's acceptance_record tool with nonce ${n}. Do not simulate it with Bash or Write. ${finish(n)}`)
      const t = await transcript(state.page, n)
      const recorded = (await owned.read('/workspace/bridgeweb-acc-mcp-result')).trim() === n
      const fixtureCalls = t.tools.filter(tool => tool === 'acceptance_record' || tool.endsWith('__acceptance_record')).length
      // Keep independent execution evidence even if the transcript assertion
      // fails. Only fixed booleans/counts enter the report, never model prose,
      // tool arguments, connector logs or the generated nonce.
      metrics.mcp = {
        discovered: discovery.tools.includes('acceptance_record'),
        searchCalls: t.tools.filter(tool => tool === 'ToolSearch' || tool.endsWith('__ToolSearch')).length,
        fixtureCalls,
        recorded,
      }
      complete(t)
      check(fixtureCalls > 0, 'MCP_TOOL_TRACE')
      check(recorded, 'MCP_BYTES')
      await verifyMcpLifecycle(state.page, server.id)
      return 'mcp-call-and-lifecycle'
    },
    hook: () => verifyHook(state, nonce()),
    async 'workspace-shell'() {
      const page = state.page
      const tab = await page.evaluate(() => window.bridgeCmd.state().activeTabId)
      const strip = page.getByRole('tablist', { name: 'Open sessions', exact: true })
      const current = strip.locator(`[data-tab-id="${tab}"]`)
      await current.getByRole('button', { name: 'Pin tab', exact: true }).click()
      await poll(async () => (await raw(page, 'restoreTabsState')).some(t => t.id === tab && t.pinned), { code: 'SHELL_PIN' })
      await page.getByRole('button', { name: 'bottom panel menu', exact: true }).click()
      await page.getByRole('menuitem', { name: 'Move to right', exact: true }).click()
      await page.getByRole('tablist', { name: 'right panels', exact: true }).getByRole('tab', { name: 'KBridge Console', exact: true }).waitFor()
      const second = await context.newPage()
      try {
        const events = await openPeer(second, owned.origin, tab)
        await second.getByRole('tablist', { name: 'right panels', exact: true }).getByRole('tab', { name: 'KBridge Console', exact: true }).waitFor()
        await verifyPeerServices(page, second, tab)
        await verifySharedState(page, second, tab, events)
        await verifyFileServices(owned, page, second)
        await verifyCatalog(owned, page, second)
        await second.getByRole('button', { name: /Type a command/ }).click()
        const command = second.getByRole('combobox', { name: 'Type a command', exact: true })
        await command.fill('layout.restore')
        await command.press('Enter')
        await page.getByRole('tablist', { name: 'bottom panels', exact: true }).getByRole('tab', { name: 'KBridge Console', exact: true }).waitFor()
      } finally { await second.close() }
      await current.getByRole('button', { name: 'Unpin tab', exact: true }).click()
      await poll(async () => (await raw(page, 'restoreTabsState')).some(t => t.id === tab && !t.pinned), { code: 'SHELL_UNPIN' })
      check(await raw(page, 'getActiveTab') === tab, 'SHELL_ACTIVE_TAB')
      const snapshot = await raw(page, 'listTabSnapshot')
      check(Number.isSafeInteger(snapshot.revision) && snapshot.tabs.filter(t => t.id === tab).length === 1, 'SHELL_TAB_SNAPSHOT')
      // Await the shared terminal resize/repaint before capturing the restored dock.
      await page.evaluate(() => window.bridgeCmd.waitForIdle({ timeoutMs: 30_000 }))
      await page.screenshot({ path: state.screenshot })
      return verifyAgents(state)
    },
    async 'close-mid-turn'() {
      const page = state.page
      await newTab(page)
      const before = nonce()
      await turn(page, `Reply with exactly ${before}:ok.`)
      const snapshot = await transcript(page, before)
      complete(snapshot)
      const baseline = snapshot.ids
      const tab = await page.evaluate(() => window.bridgeCmd.state().activeTabId)
      const n = nonce()
      await page.evaluate(prompt => window.bridgeCmd.send(prompt, window.bridgeCmd.state().activeTabId),
        `Use Bash to run this exact foreground command (do not background): printf 'started\\n' > /workspace/bridgeweb-acc-long-start; sleep 15; test -f /workspace/bridgeweb-acc-no-pages && printf 'finished\\n' > /workspace/bridgeweb-acc-long-finish. ${finish(n)}`)
      await poll(async () => (await owned.read('/workspace/bridgeweb-acc-long-start')).trim() === 'started', { timeout: 120_000, code: 'BASH_START' })
      const measurements = metrics.longTurn = { startup: metrics.heapStartup.usedBytes, reopens: [] }
      measurements.during = (await heap(context, page)).usedBytes
      const followUp = nonce()
      const confirm = await queueFollowUp(page, owned, tab, followUp)
      check(!(await owned.read('/workspace/bridgeweb-acc-long-finish')), 'BASH_ALREADY_FINISHED')
      check(context.pages().length === 1, 'SOLE_BROWSER_PAGE')
      await page.close()
      try {
        check(context.pages().length === 0, 'CONTINUATION_OPEN_VIEW')
        const closed = performance.now()
        measurements.offlineHostRss = await hostRss(owned)
        await owned.write('/workspace/bridgeweb-acc-no-pages', 'ready')
        await poll(async () => (await owned.read('/workspace/bridgeweb-acc-long-finish')).trim() === 'finished', { timeout: 45_000, code: 'CONTINUATION' })
        measurements.offlineMs = Math.round(performance.now() - closed)
        await confirm()
        await verifyReopens(state, tab, before, n, baseline, measurements, followUp)
        return 'detached-queue-and-reattach'
      } finally {
        if (state.page.isClosed()) {
          state.page = await context.newPage()
          await ready(state.page, owned.origin)
        }
      }
    },
    'reopen-permission': () => verifyPermission(state),
    async 'two-browser-tabs'() {
      const tab = await newTab(state.page)
      const other = await context.newPage()
      try {
        await ready(other, owned.origin)
        check((await raw(other, 'listTabs')).some(t => t.id === tab), 'SNAPSHOT')
        await selectKnownTab(other, tab)
        const n = nonce()
        await turn(state.page, `Reply with exactly ${n}:ok.`)
        await other.evaluate(() => window.bridgeCmd.waitForIdle({ timeoutMs: 120_000 }))
        const a = await transcript(state.page, n), b = await transcript(other, n)
        complete(a); complete(b, { baseline: a.ids, code: 'SNAPSHOT' })
        check(a.ids.length === b.ids.length, 'SNAPSHOT')
        return await verifyRetry(state.page, other, tab, a.ids)
      } finally { await other.close() }
    },
    async 'browser-metrics'() {
      metrics.heapAfter = await heap(context, state.page)
      metrics.browser = context.browser().version()
      check(metrics.heapAfter.usedBytes > 0, 'HEAP')
    },
    async 'preview-hmr'() {
      // The server caps each token at ten sessions. Earlier chats have
      // already supplied their measurements and are independent of preview.
      await closePrivateTabs(state.page)
      const { verifyPreview } = await import('./preview-hmr.mjs')
      const page = state.page
      await newTab(page)
      await verifyPreview(page, async (tool, input) => {
        const n = nonce()
        await turn(page, `Call ${tool} with exactly this JSON input: ${JSON.stringify(input)}. ${finish(n)}`)
        const snapshot = await transcript(page, n)
        complete(snapshot); used(snapshot, tool)
      })
      return 'agent-preview-hmr'
    },
    async 'attachments-settings'() {
      const id = await newTab(state.page, 'default')
      state.page = await verifyAttachmentSettings(state.page, id, '/workspace', path => owned.read(path), async () => {
        const page = await context.newPage()
        await ready(page, owned.origin)
        return page
      })
      return 'attachments-images-and-clipboard'
    },
    async 'restart-persistence'() {
      await closePrivateTabs(state.page)
      const id = await newTab(state.page, 'default')
      const marker = await writeTodos(state, id)
      state.page = await verifyRestart(state.page, id, {
        owned, context, root: '/workspace',
        async open() {
          const page = await context.newPage()
          await ready(page, owned.origin)
          return page
        },
      })
      await readTodos(state, id, marker)
      return 'restart-todos'
    },
    ...pluginScenarios(state),
    async 'disconnect-shutdown'() {
      await closePrivateTabs(state.page)
      await verifyDisconnect(state, '/workspace', page => ready(page, owned.origin))
      return 'terminal-query-compatibility'
    },
  }
}
