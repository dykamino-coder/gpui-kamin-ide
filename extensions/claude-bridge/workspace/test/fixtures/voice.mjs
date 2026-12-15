import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'

export async function checkVoice(t, page) {
  const requests = []
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = await new Response(Buffer.concat(chunks), { headers: {
      'Content-Type': req.headers['content-type'],
    } }).formData()
    requests.push({ model: body.get('model'), recording: body.get('file') })
    if (requests.length === 1) res.writeHead(503).end('private failure')
    else res.end(JSON.stringify({ text: 'Распознано' }))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => server.close(resolve)))
  const config = await page.evaluate(() => window.kaminBridge.getConfig())
  const set = value => page.evaluate(async value => {
    window.kaminBridge.setConfig(value)
    await window.kaminBridge.getConfig()
  }, value)
  await set({ ...config, whisperUrl: 'http://127.0.0.1:' + server.address().port, whisperModel: 'fixture-model' })
  try {
    const entry = fileURLToPath(new URL('../../../webview/src/hooks/encode-recording.ts', import.meta.url))
    const js = await build({ entryPoints: [entry], bundle: true, write: false, platform: 'browser', format: 'esm' })
    await page.route('**/voice-test.js', route => route.fulfill({ body: js.outputFiles[0].text, contentType: 'text/javascript' }))
    const run = seconds => page.evaluate(async seconds => {
      const { encodeRecording } = await import('/voice-test.js')
      const size = seconds * 16000 * 2
      const bytes = new Uint8Array(44 + size)
      const view = new DataView(bytes.buffer)
      bytes.set(new TextEncoder().encode('RIFF    WAVEfmt '))
      bytes.set(new TextEncoder().encode('data'), 36)
      for (const [offset, value] of [[4, size + 36], [16, 16], [24, 16000], [28, 32000], [40, size]]) {
        view.setUint32(offset, value, true)
      }
      for (const [offset, value] of [[20, 1], [22, 1], [32, 2], [34, 16]]) view.setUint16(offset, value, true)
      const encoded = await encodeRecording(new Blob([bytes], { type: 'audio/wav' }), new AbortController().signal)
      return window.kaminBridge.whisperTranscribe(encoded, 'audio/wav')
    }, seconds)
    assert.deepEqual(await run(1), { error: 'Transcription failed (HTTP 503)' })
    assert.deepEqual(await run(300), { text: 'Распознано' })
    assert.equal(requests.length, 2)
    const { model, recording } = requests[1]
    assert.equal(model, 'fixture-model')
    assert.equal(recording.name, 'recording.wav')
    assert.equal(recording.type, 'audio/wav')
    assert.equal(recording.size, 9600044)
    assert.equal(await recording.slice(0, 4).text(), 'RIFF')
  } finally { await set(config) }
}
