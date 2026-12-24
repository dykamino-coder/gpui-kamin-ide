import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { AgentEvent } from '@kamin/bridge-contracts/agent-events'
import { CodexTranscriptProjector } from './transcript'
import { codexImageBlock, hasRemoteImages, InOrder, inlineRemoteImages } from './codex-media'

const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')
let server: http.Server
let origin = ''
beforeAll(async () => {
  server = http.createServer((req, res) => {
    if (req.url === '/pixel.png') res.writeHead(200, { 'content-type': 'image/png' }).end(png)
    else if (req.url === '/page.html') res.writeHead(200, { 'content-type': 'text/html' }).end('<html></html>')
    else res.writeHead(404).end()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())))

const base = { threadId: 't', at: 0 }

describe('remote pictures of a Codex chat', () => {
  it('are fetched by the server into the journal entry; the page gets the picture itself', async () => {
    // A dynamic tool's inputImage {imageUrl} (codex app-server DynamicToolCallOutputContentItem).
    const event: AgentEvent = {
      ...base,
      kind: 'tool.completed',
      id: 'shot',
      turnId: 'u',
      tool: { source: 'dynamic', name: 'screenshot' },
      input: {},
      status: 'completed',
      output: [
        { type: 'image', url: `${origin}/pixel.png` },
        { type: 'image', url: `${origin}/page.html` },
        { type: 'image', url: `${origin}/missing.png` },
      ],
    }
    expect(hasRemoteImages(event)).toBe(true)
    const ready = await inlineRemoteImages(event)
    expect(hasRemoteImages(ready)).toBe(true) // the two that are not pictures stay named
    const [, result] = new CodexTranscriptProjector().project(ready)
    const blocks = (result!.message!.content as { content: unknown }[])[0]!.content
    expect(blocks).toEqual([
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: png.toString('base64') } },
      { type: 'text', text: `[Image not loaded: ${origin}/page.html]` },
      { type: 'text', text: `[Image not loaded: ${origin}/missing.png]` },
    ])
  })

  it('writes an inline picture as its bytes, with the type they really have', () => {
    const data = png.toString('base64')
    const source = { type: 'base64', media_type: 'image/png', data }
    expect(codexImageBlock(`data:image/png;base64,${data}`)).toEqual({ type: 'image', source })
    expect(codexImageBlock(`data:image/jpeg;charset=binary;base64,${data}`)).toEqual({ type: 'image', source })
    for (const broken of ['data:image/png;base64,', 'data:image/svg+xml,%3Csvg/%3E'])
      expect(codexImageBlock(broken)).toEqual({
        type: 'text',
        text: '[Image unavailable: its inline data cannot be read]',
      })
  })

  it('keeps the journal in event order while a picture is fetched', async () => {
    const written: string[] = []
    const order = new InOrder(() => {})
    let release!: () => void
    order.run(() => void written.push('before'))
    order.run(() => new Promise<void>((resolve) => (release = resolve)).then(() => void written.push('picture')))
    order.run(() => void written.push('after'))
    expect(written).toEqual(['before'])
    release()
    await expect.poll(() => written).toEqual(['before', 'picture', 'after'])
    order.run(() => void written.push('next'))
    expect(written.at(-1)).toBe('next')
  })
})
