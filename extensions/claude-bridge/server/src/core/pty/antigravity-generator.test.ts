import { testDirectorySync } from '../../../test-support/test-directory.mts'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { randomUUID } from 'node:crypto'
import { it, expect } from 'vitest'
import { generatorText } from './antigravity-generator'
import { AntigravityTranscript } from './antigravity-transcript'
import { generatorTool, nativeImageTool, imageHook } from './antigravity-tool-gate'
import { antigravitySubagents } from './antigravity-steps'

it('preserves unrelated links, labels and code when removing a confirmed generated file', () => {
  const uri = 'file:///verified/boat.jpg'
  const jobs = { renderedFiles: [uri] }
  const suffix = ' ([boat.jpg](' + uri + '))'
  const ref = '![image](' + uri + ')'
  for (const text of [
    'Example' + suffix.replace('boat.jpg', 'other.jpg'),
    ref + ' plus notes',
    '![other](file:///other/boat.jpg)',
    '`' + ref + '`',
    '~~~\n' + ref + '\n~~~',
  ]) {
    expect(generatorText(text, jobs)).toBe(text)
  }
  expect(generatorText('Result' + suffix + ':\n' + ref, jobs)).toBe('Result.')
  expect(generatorText('Result:\n\n' + ref + '\n\nFile: [boat.jpg](' + uri + ')\n\nEnd', jobs)).toBe('Result:\n\nEnd')
  expect(generatorText('File: [notes](' + uri + ')', jobs)).toBe('File: [notes](' + uri + ')')
  expect(generatorText(ref, {})).toBe(ref)
})

const invoke = { name: 'invoke_subagent', args: { TypeName: 'image-generator', Prompt: 'Boat', Role: 'Illustrator' } }
it('restricts native generator and return address', () => {
  expect(antigravitySubagents(invoke)).toEqual([{ typeName: 'image-generator', role: 'Illustrator', prompt: 'Boat' }])
  expect(antigravitySubagents({ ...invoke, args: { ...invoke.args, Subagents: [] } })).toBeNull()
  expect(nativeImageTool(invoke, '', true)).toBeUndefined()
  expect(nativeImageTool(invoke, '', false)?.decision).toBe('auto_approve')
  const send = { name: 'send_message', args: { Message: 'Ready', Recipient: 'parent' } }
  const generate = { name: 'generate_image', args: { ImageName: 'boat', Prompt: 'Ship', AspectRatio: '1:1' } }
  for (const call of [generate, send]) {
    expect(generatorTool(call, '', 'parent', true)).toBeUndefined()
    expect(generatorTool(call, '', 'parent', false)?.decision).toBe('auto_approve')
  }
  expect(generatorTool(send, '', 'other', false)).toBeUndefined()
  expect(generatorTool(invoke, '', 'parent', false)).toBeUndefined()
  expect(
    generatorTool({ ...generate, args: { ...generate.args, AspectRatio: 'bad' } }, '', 'parent', false),
  ).toBeUndefined()
})

it.each(['own', 'foreign', 'link', 'wrongSender'])('projects only a verified child JPEG after restart (%s)', (mode) => {
  const dir = fs.realpathSync(testDirectorySync(path.join(os.tmpdir(), 'agy-child-')))
  try {
    const parent = randomUUID(),
      child = randomUUID()
    const root = (id: string) => path.join(dir, 'brain', id)
    const log = (id: string) => {
      const f = path.join(root(id), '.system_generated/logs/transcript_full.jsonl')
      fs.mkdirSync(path.dirname(f), { recursive: true })
      return f
    }
    const input = log(parent),
      output = path.join(dir, 'out')
    const append = (file: string, step_index: number, type: string, details: object) =>
      fs.appendFileSync(file, JSON.stringify({ step_index, type, status: 'DONE', source: 'MODEL', ...details }) + '\n')
    append(input, 1, 'PLANNER_RESPONSE', { tool_calls: [invoke] })
    append(input, 2, 'GENERIC', {
      content: 'Created the following subagent:\n{\n "conversationId": "' + child + '"\n}',
    })
    const open = () => new AntigravityTranscript(input, output, parent, () => {})
    const first = open()
    first.drain()
    expect(first.generatingImage).toBe(true)
    const next = open()
    expect(next.ownsGenerator(child)).toBe(true)
    expect(next.ownsGenerator(randomUUID())).toBe(false)
    next.childStopped(child, 'completed')
    expect(next.ownsGenerator(child)).toBe(false)
    expect(next.generatingImage).toBe(false)
    const file = path.join(root(mode === 'foreign' ? child : parent), 'boat_1797205951045.jpg')
    const trace = log(child)
    fs.writeFileSync(file, Buffer.from([255, 216, 255, 217]))
    if (mode === 'link') fs.linkSync(file, path.join(dir, 'linked'))
    append(trace, 0, 'SYSTEM_MESSAGE', {
      content: ' sender=' + (mode === 'wrongSender' ? randomUUID() : parent) + ' priority=HIGH',
    })
    append(trace, 1, 'PLANNER_RESPONSE', { tool_calls: [{ name: 'generate_image' }] })
    append(trace, 2, 'GENERIC', { media: [{ mime_type: 'image/jpeg', uri: pathToFileURL(file).href }] })
    for (const index of [3, 4])
      append(input, index, 'SYSTEM_MESSAGE', {
        content:
          '<SYSTEM_MESSAGE>\n[Message] timestamp=t sender=system priority=HIGH content=Subagent ' +
          child +
          ' has gone idle.',
      })
    append(input, 5, 'PLANNER_RESPONSE', { tool_calls: [{ name: 'read_file', args: { Path: file } }] })
    append(input, 6, 'GENERIC', { content: 'unavailable' })
    append(input, 7, 'PLANNER_RESPONSE', {
      content:
        'Boat ([' +
        path.basename(file) +
        '](' +
        pathToFileURL(file).href +
        ')):\n\n![boat](' +
        file +
        ')\nSaved file: [boat](' +
        pathToFileURL(file).href +
        ')',
    })
    next.drain()
    const owner = { nativeId: parent, transcript: next }
    const read = { name: 'read_file', args: { Path: file } }
    const session = { launchConfig: { permissionMode: 'default' } } as Parameters<typeof imageHook>[5]
    const check = (request = read, id = parent) => imageHook(request, dir, owner, id, true, session)
    expect(check()?.decision).toBe(mode === 'own' ? 'auto_approve' : undefined)
    expect(check(read, child)).toBeUndefined()
    expect(imageHook(read, dir, owner, parent, false, session)).toBeUndefined()
    expect(
      imageHook(read, dir, owner, parent, true, {
        ...session,
        launchConfig: { ...session.launchConfig!, permissionMode: 'plan' },
      }),
    ).toBeUndefined()
    expect(check({ ...read, args: { Path: file + '.other' } })).toBeUndefined()
    expect(check({ ...read, args: { ...read.args, other: true } } as typeof read)).toBeUndefined()
    expect(open().ownsGeneratedImage(file)).toBe(false)
    fs.writeFileSync(file, Buffer.from([255, 216, 255, 212]))
    expect(check()).toBeUndefined()
    if (mode === 'own') {
      fs.writeFileSync(file, Buffer.from([255, 216, 255, 217]))
      expect(check()?.decision).toBe('auto_approve')
      append(input, 8, 'USER_INPUT', { content: 'Next' })
      next.drain()
      expect(check()).toBeUndefined()
    }
    const projected = fs.readFileSync(output, 'utf8')
    expect(projected.includes('Boat ([')).toBe(mode !== 'own')
    expect(projected.includes('![boat]')).toBe(mode !== 'own')
    expect(projected.includes('Saved file:')).toBe(mode !== 'own')
    expect(next.generatingImage).toBe(false)
    expect(fs.readFileSync(output, 'utf8').match(/"type":"image"/g) ?? []).toHaveLength(mode === 'own' ? 1 : 0)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
