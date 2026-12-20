import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { expect, it } from 'vitest'
import { HOOK_RELAY_TOKEN_ENV } from '../hooks/command-relay'
import { agyRelayScript, AGY_HOOK_BASE_ENV } from './antigravity-home'

it('bounds status reporters even if the CLI leaves stdin open or Bridge never replies', async () => {
  let received = 0
  const server = createServer((req) => {
    req.resume()
    received++
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Expected loopback port')
    const env = {
      ...process.env,
      [AGY_HOOK_BASE_ENV]: `http://127.0.0.1:${address.port}`,
      [HOOK_RELAY_TOKEN_ENV]: 'fixture',
    }
    const run = async (leaveOpen: boolean) => {
      const child = spawn(process.execPath, ['-e', agyRelayScript('Status')], { env, windowsHide: true })
      const closed = once(child, 'close')
      const guard = setTimeout(() => child.kill(), 8000)
      let output = ''
      child.stdout.on('data', (chunk) => (output += chunk))
      child.stderr.on('data', (chunk) => (output += chunk))
      try {
        if (leaveOpen) child.stdin.write('{')
        else child.stdin.end('{}')
        const [code, signal] = await closed
        return { code, signal, output }
      } finally {
        clearTimeout(guard)
        child.stdin.destroy()
      }
    }
    const clean = { code: 0, signal: null, output: '' }
    expect(await Promise.all([run(true), run(false)])).toEqual([clean, clean])
    expect(received).toBe(1)
  } finally {
    server.close()
    server.closeAllConnections()
  }
}, 12_000)
