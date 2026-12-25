import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, expect, it, vi } from 'vitest'
import { handleMcpCall, type McpCallCtx } from './mcp-call-ctx.test-support'
import type { McpResult } from '@kamin/bridge-host/main/mcp/tool-result'
import { PermissionManager } from '@kamin/bridge-host/main/mcp/permission-manager'
import { readImage } from '@kamin/bridge-host/main/mcp/tools/read-image'
import { readFile } from '@kamin/bridge-host/main/mcp/tools/file-system'

vi.mock('vscode', () => ({}))

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-image-read-'))
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

async function run(size: number, durable: boolean) {
  const file = path.join(dir, 'sample.png')
  fs.writeFileSync(file, Buffer.alloc(size, 17))
  let result: McpResult | undefined
  const ctx: McpCallCtx = {
    window: { webContents: { send() {} }, isDestroyed: () => false }, tabId: 'test',
    permissionManager: new PermissionManager(),
    send() {}, denyMcp: (_, reason) => { throw new Error(reason) },
    reportDeliveryFailure() { throw new Error('Unexpected delivery failure') },
    pendingMcpCalls: new Map(), pendingPermissions: new Map(),
    permissionMode: () => 'bypassPermissions',
    deliverResult: async outcome => {
      if (outcome.type === 'mcp:response') result = outcome.result as McpResult
      return outcome
    },
  }
  await handleMcpCall(ctx, {
    requestId: 'sample', toolName: 'Read', input: { file_path: file, resultByteLimit: 99999999 },
    ...(durable ? { taskOwner: 'owner', executorId: 'executor' } : {}),
  })
  return result
}

it.each([[false, 3 << 20], [true, 384 << 10]] as const)(
  'rejects images that cannot fit after base64 before reading bytes, durable=%s', async (durable, size) => {
    const open = vi.spyOn(fsp, 'open')
    const read = vi.spyOn(fsp, 'readFile')
    try {
      const result = await run(size, durable)
      expect(result?.isError).toBe(true)
      expect(result?.content[0]?.text).toMatch(/image.*resize/i)
      for (const spy of [open, read]) expect(spy.mock.calls.some(([file]) => file === path.join(dir, 'sample.png'))).toBe(false)
    } finally { open.mockRestore(); read.mockRestore() }
  })

it.each([[false, 2 << 20], [true, 370 << 10]] as const)(
  'returns the complete image when it fits, durable=%s', async (durable, size) => {
    const result = await run(size, durable)
    expect(result?.content[0]?.type).toBe('image')
    expect(result?.content[0]?.mimeType).toBe('image/png')
    expect(result?.content[0]?.data === Buffer.alloc(size, 17).toString('base64')).toBe(true)
  })

it('accounts for base64 padding and the image block at the exact result boundary', async () => {
  const file = path.join(dir, 'padding.JPG')
  fs.writeFileSync(file, 'ab')
  const expected = { content: [{ type: 'image', data: 'YWI=', mimeType: 'image/jpeg' }] }
  const bytes = Buffer.byteLength(JSON.stringify(expected))
  expect(await readFile({ file_path: file }, { resultByteLimit: bytes })).toEqual(expected)
  expect((await readFile({ file_path: file }, { resultByteLimit: bytes - 1 })).isError).toBe(true)
})

it('does not follow growth between inspection and opening an image', async () => {
  const file = path.join(dir, 'growing.gif')
  fs.writeFileSync(file, 'abc')
  const initial = fs.statSync(file)
  fs.appendFileSync(file, 'def')
  const result = await readImage(file, '.gif', initial)
  expect(result.isError).toBe(true)
  expect(result.content[0]?.text).toContain('changed')
})
