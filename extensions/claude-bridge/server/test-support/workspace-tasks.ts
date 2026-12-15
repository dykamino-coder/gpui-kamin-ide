import { expect } from 'vitest'
import { MODERN_MCP, TASK_EXTENSION } from '../src/core/pty/mcp-modern'

/** Exercise the negotiated Tasks path against a connected workspace, including cancellation. */
export async function verifyWorkspaceTasks(url: string, token: string) {
  let id = 10000
  async function rpc(method: string, params: Record<string, unknown>) {
    const _meta = {
      'io.modelcontextprotocol/protocolVersion': MODERN_MCP,
      'io.modelcontextprotocol/clientCapabilities': { extensions: { [TASK_EXTENSION]: {} } },
    }
    const requestId = ++id
    const response = await fetch(url, {
      method: 'POST',
      signal: AbortSignal.timeout(5000),
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + token,
        'MCP-Protocol-Version': MODERN_MCP,
        'Mcp-Method': method,
        ...(method === 'tools/call' ? { 'Mcp-Name': String(params.name) } : {}),
      },
      body: JSON.stringify({ jsonrpc: '2.0', method, id: requestId, params: { ...params, _meta } }),
    })
    const body = await response.json()
    expect(response.status, JSON.stringify(body.error)).toBe(200)
    expect(body.id).toBe(requestId)
    expect(body.error).toBeUndefined()
    return body.result
  }
  for (const name of ['Bash', 'PowerShell']) {
    const start = async (command: string) => {
      const handle = await rpc('tools/call', { name, arguments: { command, run_in_background: true } })
      expect(handle).toMatchObject({ resultType: 'task', status: 'working', taskId: expect.any(String) })
      return { taskId: handle.taskId }
    }
    const task = await start('echo workspace-' + name)
    const get = () => rpc('tasks/get', task)
    await expect.poll(async () => (await get()).status, { timeout: 5000 }).toBe('completed')
    expect((await get()).result.content[0].text).toContain('workspace-' + name)
    const pending = await start(name === 'Bash' ? 'sleep 12' : 'Start-Sleep -Seconds 12')
    expect((await rpc('tasks/get', pending)).status).toBe('working')
    expect((await rpc('tasks/cancel', pending)).resultType).toBe('complete')
    await expect.poll(async () => (await rpc('tasks/get', pending)).status, { timeout: 5000 }).not.toBe('working')
    const outcome = await rpc('tasks/get', pending)
    expect(outcome).toMatchObject({ status: 'cancelled' })
  }
}
