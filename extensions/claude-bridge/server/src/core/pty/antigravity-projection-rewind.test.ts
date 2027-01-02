import { root, rows, chat, stepLine, project } from './antigravity-test-env.test-support'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { AntigravityTranscript } from './antigravity-transcript'

describe('Antigravity transcript projection', () => {
  it.each(['missing', 'empty', 'torn'])('keeps the prior projection when the full source is %s', async (state) => {
    const preview = path.join(root, 'transcript.jsonl'),
      full = path.join(root, 'transcript_full.jsonl')
    const output = path.join(root, 'projected.jsonl')
    fs.writeFileSync(preview, stepLine('USER_INPUT', { content: 'Keep history' }))
    new AntigravityTranscript(preview, output, 'native', () => {}).drain()
    if (state !== 'missing') fs.writeFileSync(full, state === 'empty' ? '' : '{"step":')
    const before = fs.readFileSync(output, 'utf8'),
      cursor = fs.readFileSync(`${output}.cursor`, 'utf8')
    await expect(new AntigravityTranscript(full, output, 'native', () => {}).restore()).rejects.toThrow(
      /Full native transcript/,
    )
    expect(fs.readFileSync(output, 'utf8')).toBe(before)
    expect(fs.readFileSync(`${output}.cursor`, 'utf8')).toBe(cursor)
  })

  it('retains the projection and cursor until a valid full-source prefix catches up', async () => {
    const preview = path.join(root, 'transcript.jsonl'),
      full = path.join(root, 'transcript_full.jsonl'),
      output = path.join(root, 'projected.jsonl')
    const first = stepLine('USER_INPUT', { step_index: 0, content: 'first' }),
      second = stepLine('USER_INPUT', { step_index: 1, content: 'second' })
    fs.writeFileSync(preview, first + second)
    new AntigravityTranscript(preview, output, 'native', () => {}).drain()
    const before = fs.readFileSync(output, 'utf8'),
      cursor = fs.readFileSync(`${output}.cursor`, 'utf8')
    fs.writeFileSync(full, first)
    await expect(new AntigravityTranscript(full, output, 'native', () => {}).restore()).rejects.toThrow(
      /Full native transcript/,
    )
    expect(fs.readFileSync(output, 'utf8')).toBe(before)
    expect(fs.readFileSync(`${output}.cursor`, 'utf8')).toBe(cursor)
    fs.appendFileSync(full, second)
    await new AntigravityTranscript(full, output, 'native', () => {}).restore()
    expect(chat(output).map((row) => row.message.content[0].text)).toEqual(['first', 'second'])
  })

  it('projects a repeated step line once', () => {
    const input = path.join(root, 'transcript.jsonl'),
      output = path.join(root, 'projected.jsonl')
    const user = stepLine('USER_INPUT', { content: 'once' })
    fs.writeFileSync(input, user + user)
    const mapper = new AntigravityTranscript(input, output, 'native', () => {})
    mapper.drain()
    fs.appendFileSync(input, user)
    new AntigravityTranscript(input, output, 'native', () => {}).drain()
    expect(rows(output)).toHaveLength(1)
  })

  it.each([false, true])('pairs 36 tools after reopening midway through a turn (rewrite=%s)', (rewrite) => {
    const input = path.join(root, 'transcript.jsonl')
    const output = path.join(root, 'projected.jsonl')
    const drain = () => new AntigravityTranscript(input, output, 'native', () => {}).drain()
    const files = Array.from({ length: 36 }, (_, i) => String(i))
    const calls = stepLine('PLANNER_RESPONSE', {
      step_index: 1,
      tool_calls: files.map((file) => ({ name: 'view_file', args: { file } })),
    })
    const results = files.map((file, i) => stepLine('VIEW_FILE', { step_index: i + 2, content: file })).reverse()
    const prefix =
      stepLine('USER_INPUT', { step_index: 0, content: 'Read files' }) + calls + results.slice(0, 15).join('')
    // A file rewritten while a tool is running can keep the completed steps
    // unchanged. No user rewind, no replacement of the planner's calls.
    const running = stepLine('VIEW_FILE', { step_index: 22, status: 'GENERATING' })
    fs.writeFileSync(input, prefix + (rewrite ? running : ''))
    drain()
    fs.writeFileSync(
      input,
      prefix + results.slice(15).join('') + stepLine('PLANNER_RESPONSE', { step_index: 38, content: 'Done' }),
    )
    drain()
    drain()
    const blocks = chat(output).flatMap((row) => row.message.content)
    const uses = blocks.filter((b) => b.type === 'tool_use')
    const answers = blocks.filter((b) => b.type === 'tool_result')
    expect(uses).toHaveLength(files.length)
    expect(answers).toHaveLength(files.length)
    expect(answers.map((b) => [b.tool_use_id, b.content]).reverse()).toEqual(uses.map((b, i) => [b.id, files[i]]))
  })

  it('reads a rewritten transcript again and projects only the steps after the rewind point', () => {
    const input = path.join(root, 'transcript.jsonl'),
      output = path.join(root, 'projected.jsonl')
    const first = stepLine('USER_INPUT', { step_index: 0, content: 'first' })
    fs.writeFileSync(
      input,
      first +
        stepLine('PLANNER_RESPONSE', { step_index: 1, content: 'old answer' }) +
        stepLine('USER_INPUT', { step_index: 2, content: 'dropped' }) +
        stepLine('PLANNER_RESPONSE', { step_index: 3, content: 'dropped answer, a long one' }),
    )
    const diagnostic = vi.fn()
    const mapper = new AntigravityTranscript(input, output, 'native', diagnostic)
    mapper.drain()
    // /rewind to the first answer: agy rewrites the file shorter, then continues.
    fs.writeFileSync(input, first + stepLine('PLANNER_RESPONSE', { step_index: 1, content: 'old answer' }))
    mapper.drain()
    fs.appendFileSync(input, stepLine('USER_INPUT', { step_index: 2, content: 'again' }))
    mapper.drain()
    expect(diagnostic).toHaveBeenCalledWith('native transcript rewritten')
    expect(chat(output).map((r) => r.message.content[0].text)).toEqual([
      'first',
      'old answer',
      'dropped',
      'dropped answer, a long one',
      'again',
    ])
  })

  it("follows agy's /rewind: a message appended at an earlier step_index forks from that message's parent", () => {
    const input = path.join(root, 'transcript.jsonl'),
      output = path.join(root, 'projected.jsonl')
    fs.writeFileSync(
      input,
      stepLine('USER_INPUT', { step_index: 0, content: 'first' }) +
        stepLine('PLANNER_RESPONSE', { step_index: 1, content: 'first answer' }) +
        stepLine('USER_INPUT', { step_index: 2, content: 'second' }) +
        stepLine('PLANNER_RESPONSE', { step_index: 3, content: 'second answer' }),
    )
    const diagnostic = vi.fn()
    new AntigravityTranscript(input, output, 'native', diagnostic).drain()
    // A restart in between: the parents are read back from the step record.
    // As agy 1.5.20 live: the file is kept; the new message takes index 2.
    fs.appendFileSync(
      input,
      stepLine('USER_INPUT', { step_index: 2, content: 'again', created_at: '2026-12-02T00:00:00Z' }) +
        stepLine('PLANNER_RESPONSE', { step_index: 3, content: 'again answer' }),
    )
    new AntigravityTranscript(input, output, 'native', diagnostic).drain()
    expect(diagnostic).toHaveBeenCalledWith('native conversation rewound')
    const out = chat(output)
    const byText = (text: string) => out.find((r) => r.message.content[0].text === text)
    expect(out.map((r) => r.message.content[0].text)).toEqual([
      'first',
      'first answer',
      'second',
      'second answer',
      'again',
      'again answer',
    ])
    expect(byText('again').parentUuid).toBe(byText('second').parentUuid)
    expect(byText('again answer').parentUuid).toBe(byText('again').uuid)
    expect(new Set(out.map((r) => r.uuid)).size).toBe(out.length)
  })

  it('waits for unfinished steps, hides rewound ones and closes calls that never got a result', () => {
    const { rows: out } = project(
      stepLine('PLANNER_RESPONSE', { status: 'GENERATING', content: 'partial' }) +
        stepLine('PLANNER_RESPONSE', { tool_calls: [{ name: 'run_command', args: {} }] }) +
        stepLine('RUN_COMMAND', { status: 'RUNNING' }) +
        stepLine('USER_INPUT', { status: 'CLEARED', content: 'rewound' }) +
        stepLine('USER_INPUT', { content: 'next' }),
    )
    expect(out.map((r) => r.type)).toEqual(['assistant', 'user', 'user'])
    const call = out[0].message.content[0]
    expect(out[1].message.content[0]).toEqual({
      type: 'tool_result',
      tool_use_id: call.id,
      content: 'No result recorded',
    })
    expect(JSON.stringify(out)).not.toContain('partial')
    expect(JSON.stringify(out)).not.toContain('rewound')
  })

  it.each(['missing', 'empty', 'unfinished'])(
    'resumes an empty projection with %s input before its first turn',
    (inputState) => {
      const input = path.join(root, 'transcript.jsonl'),
        output = path.join(root, 'projected.jsonl')
      const line = stepLine('USER_INPUT', { content: 'first after empty resume' })
      if (inputState !== 'missing') fs.writeFileSync(input, inputState === 'empty' ? '' : line.slice(0, -1))
      new AntigravityTranscript(input, output, 'native', () => {}).drain()
      expect(JSON.parse(fs.readFileSync(`${output}.cursor`, 'utf8'))).toMatchObject({
        input: 0,
        output: 0,
        parent: null,
      })
      const resumed = new AntigravityTranscript(input, output, 'native', () => {})
      fs.writeFileSync(input, line)
      resumed.drain()
      resumed.drain()
      expect(rows(output)).toHaveLength(1)
      expect(rows(output)[0].message.content).toEqual([{ type: 'text', text: 'first after empty resume' }])
    },
  )

  it('recovers a legacy empty projection without its cursor', () => {
    const input = path.join(root, 'transcript.jsonl'),
      output = path.join(root, 'projected.jsonl')
    fs.writeFileSync(output, '')
    fs.writeFileSync(`${output}.steps`, '')
    const resumed = new AntigravityTranscript(input, output, 'native', () => {})
    fs.writeFileSync(input, stepLine('USER_INPUT', { content: 'legacy resume' }))
    resumed.drain()
    expect(rows(output)).toHaveLength(1)
  })
})
