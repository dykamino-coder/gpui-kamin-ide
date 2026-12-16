import { project, root, rows, stepLine } from './antigravity-test-env.test-support'
import { StepMediaReader } from './antigravity-media'
import { AntigravityTranscript } from './antigravity-transcript'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, it, vi } from 'vitest'

it('coalesces URL reads and ignores an old completion after rewind, even for the same URL', async () => {
  const reader = new StepMediaReader()
  const diagnostic = vi.fn()
  const read = () =>
    reader.read('input', { media: [{ uri: 'https://example.test/image', mime_type: 'image/png' }] }, 'same', diagnostic)
  let late!: (response: Response) => void
  const old = new Promise<Response>((resolve) => {
    late = resolve
  })
  const fetch = vi.spyOn(globalThis, 'fetch').mockReturnValueOnce(old).mockResolvedValueOnce(new Response('new'))
  try {
    expect(read()).toBeUndefined()
    expect(read()).toBeUndefined()
    expect(fetch).toHaveBeenCalledTimes(1)
    reader.reset()
    expect(read()).toBeUndefined()
    await new Promise<void>((resolve) => setImmediate(resolve))
    late(new Response('old'))
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(read()).toMatchObject([{ source: { data: Buffer.from('new').toString('base64') } }])
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(diagnostic).not.toHaveBeenCalled()
  } finally {
    fetch.mockRestore()
  }
})

const png = Buffer.from('89504e470d0a1a0a00000000', 'hex')
function picture(uri: string) {
  return stepLine('GENERATE_IMAGE', { step_index: 8, media: [{ uri, mime_type: 'image/png' }] })
}
function artifact() {
  const file = path.join(root, '.system_generated', 'steps', '8', 'hill #1.png')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, png)
  return file
}

it('projects a generated image from an absolute native path inside the matching step', () => {
  const { rows, diagnostic } = project(picture(artifact()))
  expect(rows.at(-1)).toMatchObject({
    type: 'assistant',
    message: { content: [{ type: 'image', source: { type: 'base64', data: png.toString('base64') } }] },
  })
  expect(diagnostic).not.toHaveBeenCalled()
})

it('does not resolve absolute paths from another directory through the general attachment reader', () => {
  const outside = path.join(root, 'other.png')
  fs.writeFileSync(outside, png)
  const { rows, diagnostic } = project(picture(outside))
  expect(diagnostic).toHaveBeenCalled()
  expect(JSON.stringify(rows)).not.toContain(png.toString('base64'))
  expect(rows.at(-1)?.message.content[0].type).toBe('tool_result')
})

it('keeps a generated image across a rewind even if the CLI deleted its file', () => {
  const file = artifact()
  const line = picture(pathToFileURL(file).href)
  const input = path.join(root, '.system_generated', 'logs', 'transcript.jsonl')
  const output = path.join(root, 'projected.jsonl')
  fs.mkdirSync(path.dirname(input), { recursive: true })
  fs.writeFileSync(input, line + stepLine('USER_INPUT', { step_index: 9, content: 'first try' }))
  const diagnostic = vi.fn()
  const transcript = new AntigravityTranscript(input, output, 'native', diagnostic)
  transcript.drain()
  const image = rows(output).at(-2)
  fs.unlinkSync(file)
  fs.writeFileSync(input, line)
  transcript.drain()
  fs.appendFileSync(input, stepLine('USER_INPUT', { step_index: 9, content: 'second try' }))
  transcript.drain()
  expect(rows(output).at(-1)).toMatchObject({
    parentUuid: image.uuid,
    message: { content: [{ type: 'text', text: 'second try' }] },
  })
  expect(rows(output).filter((r) => r.uuid === image.uuid)).toHaveLength(1)
})

it('resumes after a repeated image whose native file was discarded without losing the next reply', () => {
  const file = artifact()
  const line = picture(pathToFileURL(file).href)
  const before = project(line).rows
  expect(before.at(-1).message.content[0].type).toBe('image')
  fs.unlinkSync(file)
  const input = path.join(root, '.system_generated', 'logs', 'transcript.jsonl')
  const output = path.join(root, 'projected.jsonl')
  fs.appendFileSync(input, line + stepLine('PLANNER_RESPONSE', { step_index: 9, content: 'after picture' }))
  const diagnostic = vi.fn()
  new AntigravityTranscript(input, output, 'native', diagnostic).drain()
  const after = rows(output)
  expect(after.slice(0, before.length)).toEqual(before)
  expect(after).toHaveLength(before.length + 1)
  expect(after.at(-1)).toMatchObject({
    parentUuid: before.at(-1).uuid,
    message: { content: [{ type: 'text', text: 'after picture' }] },
  })
  expect(diagnostic).not.toHaveBeenCalled()
})
