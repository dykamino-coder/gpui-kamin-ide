import { createHash } from 'node:crypto'
import path from 'node:path'
import { expect, it } from 'vitest'
import { Client } from '../../../test-support/session-client'
import { app, createChat, port, state } from './session-codex-fixture.test-support'

it('gives a ChatGPT chat the rules for the file its tool call read, through the MCP endpoint', async () => {
  const owner = createHash('sha256').update('tok-a').digest('hex').slice(0, 16)
  const sync = async (rules: Record<string, string>) => {
    const response = await fetch(`http://127.0.0.1:${port}/api/sync/${owner}/user`, {
      method: 'POST',
      headers: { authorization: 'Bearer tok-a', 'content-type': 'application/json' },
      body: JSON.stringify({ rules }),
    })
    expect(await response.json()).toMatchObject({ ok: true })
  }
  const client = await Client.open(port)
  try {
    await sync({ 'ts.md': '---\npaths: "*.ts"\n---\nTS-RULE' })
    const cwd = path.join(state.home, 'rules')
    const created = await createChat(client, { engine: 'codex', cwd })
    const { getSession } = await import('./session-core')
    const session = getSession(created.sessionId)!
    const read = async (file: string, windowId: string) => {
      const response = await app.request('/mcp/' + session.id, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + session.mcpToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'Read', arguments: { file_path: path.join(cwd, file) }, _meta: { windowId } },
        }),
      })
      const body = await response.text()
      const { result } = JSON.parse(body.startsWith(':') ? body.split('data: ')[1]!.trim() : body)
      return result.content.map((block: { text: string }) => block.text)
    }
    expect(await read('a.md', 't:0')).toEqual(['host ran Read'])
    expect(await read('a.ts', 't:0')).toEqual(['host ran Read', expect.stringContaining('TS-RULE')])
    expect(await read('b.ts', 't:0')).toEqual(['host ran Read'])
    expect(await read('b.ts', 't:1')).toEqual(['host ran Read', expect.stringContaining('TS-RULE')])
  } finally {
    client.send({ type: 'session:end' })
    client.close()
    await sync({})
  }
}, 30_000)
