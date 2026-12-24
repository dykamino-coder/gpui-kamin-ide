import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { serve } from '@hono/node-server'
import { Hono } from 'hono'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { mountKaminideUpdates } from './kaminide-updates'

const NAME = 'KaminIDE_1.0.10_x64-setup.exe'
const FILE = Buffer.from(Array.from({ length: 200_000 }, (_, i) => i % 251))
let dir = ''
let base = ''
let server: ReturnType<typeof serve>

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kaminide-updates-'))
  fs.writeFileSync(path.join(dir, NAME), FILE)
  fs.writeFileSync(path.join(dir, 'KaminIDE_1.0.9_x64-setup.exe'), 'old')
  const app = new Hono()
  mountKaminideUpdates(app, [dir])
  await new Promise<void>((resolve) => {
    server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' }, () => resolve())
  })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/updates/kaminide`
})
afterEach(() => {
  server.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

const sha = (data: Buffer) => createHash('sha256').update(data).digest('hex')
const manifest = async () => (await fetch(`${base}/windows/x86_64/1.0.9`)).json()

it('offers the newest installer with the checksum of the served file', async () => {
  const update = await manifest()
  expect(update).toMatchObject({ version: '1.0.10', sha256: sha(FILE), size: FILE.length })
  const body = Buffer.from(await (await fetch(update.url)).arrayBuffer())
  expect(sha(body)).toBe(update.sha256)
  expect((await fetch(`${base}/windows/x86_64/1.0.10`)).status).toBe(204)
})

it('follows a replaced installer', async () => {
  await manifest()
  fs.writeFileSync(path.join(dir, NAME), 'rebuilt')
  expect(await manifest()).toMatchObject({ sha256: sha(Buffer.from('rebuilt')), size: 7 })
})

it('continues a broken download from the asked byte', async () => {
  const rest = await fetch(`${base}/artifact/${NAME}`, { headers: { Range: 'bytes=150000-' } })
  expect(rest.status).toBe(206)
  expect(rest.headers.get('content-range')).toBe(`bytes 150000-199999/200000`)
  expect(Buffer.from(await rest.arrayBuffer()).equals(FILE.subarray(150_000))).toBe(true)
  const beyond = await fetch(`${base}/artifact`, { headers: { Range: 'bytes=200000-' } })
  expect(beyond.status).toBe(200)
  await beyond.body?.cancel()
})
