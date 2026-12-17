import { createServer } from 'node:http'
import { afterEach, expect, it, vi } from 'vitest'
import { transcribeAudio } from './transcription'

const close: Array<() => Promise<void>> = []
afterEach(async () => { for (const cleanup of close.splice(0)) await cleanup() })

it('posts actual recorded bytes, configured model and host credential as multipart', async () => {
  let requestBody = ''
  let authorization = ''
  const server = createServer(async (request, response) => {
    authorization = request.headers.authorization ?? ''
    for await (const chunk of request) requestBody += chunk.toString()
    response.setHeader('Content-Type', 'application/json')
    response.end(JSON.stringify({ text: 'recognized fixture speech' }))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  close.push(() => new Promise(resolve => server.close(() => resolve())))
  const port = (server.address() as { port: number }).port
  const result = await transcribeAudio({ whisperUrl: `http://127.0.0.1:${port}/transcribe`, whisperModel: 'fixture-model', whisperToken: 'fixture-only' },
    Buffer.from('RIFF fixture recording bytes').toString('base64'), 'audio/wav')
  expect(result).toEqual({ text: 'recognized fixture speech' })
  expect(authorization).toBe('Bearer fixture-only')
  expect(requestBody).toContain('filename="recording.wav"')
  expect(requestBody).toContain('RIFF fixture recording bytes')
  expect(requestBody).toContain('fixture-model')
})

it('rejects unconfigured, invalid and oversized recordings without a network request', async () => {
  expect(await transcribeAudio({}, '', 'audio/wav')).toHaveProperty('error')
  const config = { whisperUrl: 'file:///private' }
  expect(await transcribeAudio(config, 'YQ==', 'audio/wav')).toHaveProperty('error')
  const network = vi.spyOn(globalThis, 'fetch')
  try {
    for (const [base64, mime] of [['!!!!', 'audio/wav'], ['YQ==', 'text/plain'], ['', 'audio/wav'], ['YQ==', 'constructor'],
      ['A'.repeat(11_184_816), 'audio/webm'], ['A'.repeat(13_981_020), 'audio/wav']]) {
      expect(await transcribeAudio({ whisperUrl: 'http://127.0.0.1:1' }, base64, mime)).toHaveProperty('error')
    }
    expect(network).not.toHaveBeenCalled()
  } finally { network.mockRestore() }
})

it('cancels oversized chunked recognition replies without forwarding their contents', async () => {
  const cancel = vi.fn()
  const response = new Response(new ReadableStream({
    start(controller) { controller.enqueue(new Uint8Array(1024 * 1024 + 1)) }, cancel,
  }))
  const network = vi.spyOn(globalThis, 'fetch').mockResolvedValue(response)
  try {
    expect(await transcribeAudio({ whisperUrl: 'https://fixture.invalid' }, 'YQ==', 'audio/wav')).toHaveProperty('error')
    expect(cancel).toHaveBeenCalledOnce()
  } finally { network.mockRestore() }
})
