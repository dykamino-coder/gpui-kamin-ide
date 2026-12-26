import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

// Use a separate SDK connection while the ordinary UI owns the permission card.
export async function rendererReplies(page, fixture, tab, conversationId) {
  const entry = fileURLToPath(new URL('../../../packages/browser-client/src/index.ts', import.meta.url))
  const sdk = await build({ entryPoints: [entry], bundle: true, write: false, platform: 'browser', format: 'esm' })
  await page.route('**/reply-sdk.js', route => route.fulfill({ body: sdk.outputFiles[0].text, contentType: 'text/javascript' }))
  await page.evaluate(async () => {
    const { createBridgeClient } = await import('/reply-sdk.js')
    window.replyClient = createBridgeClient()
    await window.replyClient.connect()
  })
  try {
    for (const deny of [true, false]) {
      const file = path.join(fixture.root, deny ? 'declined.txt' : 'external.txt')
      const pending = fixture.callTool('Write', { file_path: file, content: 'not executed' }, conversationId)
      pending.catch(() => {})
      await page.waitForFunction(file => window.prompts.some(p => p.input.file_path === file), file)
      const prompt = await page.evaluate(file => window.prompts.find(p => p.input.file_path === file), file)
      assert.equal(prompt.id, tab)
      const { requestId } = prompt
      const result = { content: [{ type: 'text', text: 'Handled by client' }] }
      await page.evaluate(async ({ requestId, result, deny }) => {
        const client = window.replyClient
        if (deny) client.send('mcp-deny', requestId, 'Client declined')
        else client.send('mcp-respond', requestId, result)
        client.send('mcp-deny', requestId, 'late')
        client.send('mcp-respond', requestId, { content: [] })
        await client.invoke('tab:list')
      }, { requestId, result, deny })
      const response = await pending
      assert.equal(response.requestId, requestId)
      assert.equal(response.type, deny ? 'mcp:denied' : 'mcp:response')
      if (deny) assert.equal(response.reason, 'Client declined')
      else assert.deepEqual(response.result, result)
      await page.waitForFunction(id => window.activity.some(c => c.requestId === id && c.status !== 'pending'), requestId)
      const observed = await page.evaluate(id => ({
        decisions: window.decisions.filter(row => row.requestId === id),
        statuses: window.activity.filter(c => c.requestId === id).map(c => c.status),
      }), requestId)
      assert.deepEqual(observed.decisions, [{ id: tab, requestId }])
      assert.deepEqual(observed.statuses, ['pending', deny ? 'denied' : 'completed'])
      assert.equal(fixture.receivedFrames().filter(f => f.requestId === requestId &&
        ['mcp:response', 'mcp:denied'].includes(f.type)).length, 1)
      await assert.rejects(readFile(file), { code: 'ENOENT' })
    }
  } finally { await page.evaluate(() => window.replyClient.disconnect()) }
}
