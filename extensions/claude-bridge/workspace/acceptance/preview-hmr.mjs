import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { poll } from './resources.mjs'
import { check } from './report.mjs'
import { startRemote } from './preview-remote.mjs'

export async function verifyPreview(page, invoke) {
  const root = await mkdtemp(join(tmpdir(), 'bridgeweb-acc-hmr-'))
  let remote
  try {
    remote = await startRemote(root)
    const { name, entry, exposedModule } = remote
    const panel = page.getByRole('region', { name: 'Preview', exact: true })
    const counter = name => panel.getByRole('button', { name, exact: true })
    const frames = new Set()
    const watch = ws => {
      if (new URL(ws.url()).pathname !== '/preview/remotes/' + name + '/ws') return
      ws.on('framereceived', ({ payload }) => {
        try { frames.add(JSON.parse(payload.toString()).type) }
        catch { frames.add('invalid-json') }
      })
    }
    page.on('websocket', watch)
    try {
      await invoke('preview_mount', { name, entry, exposedModule, props: { label: 'one' } })
      await counter('Before one 0').click()
      await counter('Before one 1').waitFor()
      await poll(() => frames.has('ok'), { code: 'PREVIEW_HMR_HANDSHAKE', timeout: 10000 })
    } finally { page.off('websocket', watch) }
    const marker = randomUUID()
    await page.evaluate(id => { window.__previewDocument = id }, marker)
    frames.clear()
    await remote.edit('After')
    await counter('After one 0').waitFor()
    check(frames.has('hash') && frames.has('ok') && !frames.has('invalid-json'), 'PREVIEW_HMR_UPDATE')
    await invoke('preview_update', { props: { label: 'two' } })
    await counter('After two 0').click()
    await counter('After two 1').waitFor()
    check(await page.evaluate(id => window.__previewDocument === id && window.__previewMounts === 1, marker),
      'PREVIEW_REMOUNT')
    await invoke('preview_unmount', {})
    await panel.waitFor({ state: 'detached' })
  } finally {
    try { await remote?.close() }
    finally { await rm(root, { recursive: true, force: true }) }
  }
}
