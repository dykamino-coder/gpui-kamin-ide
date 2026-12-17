import { root, stepLine, project } from './antigravity-test-env.test-support'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { isEngineUsageLine, isUsagelessItemLine, lineEngine } from '@kamin/bridge-contracts/engine-accounting'

describe('Antigravity transcript projection', () => {
  it.each(['own step', 'other step', 'outside', 'missing', 'unsupported', 'oversized', 'linked step', 'linked file'])(
    'preserves native image media only from its conversation step: %s',
    (kind) => {
      const step = path.join(root, '.system_generated', 'steps', '44')
      fs.mkdirSync(step, { recursive: true })
      const file = kind === 'outside' ? path.join(root, 'private.png') : path.join(step, 'media_0.png')
      if (kind !== 'missing')
        fs.writeFileSync(file, kind === 'oversized' ? Buffer.alloc(4 * 1024 * 1024 + 1) : Buffer.from('native-image'))
      if (kind === 'linked step') {
        const target = path.join(root, 'outside-step')
        fs.renameSync(step, target)
        fs.symlinkSync(target, step, 'junction')
      } else if (kind === 'linked file') {
        const target = path.join(root, 'private.png')
        fs.renameSync(file, target)
        fs.symlinkSync(target, file)
      }
      const { rows: out, diagnostic } = project(
        stepLine('GENERIC', {
          step_index: kind === 'other step' ? 45 : 44,
          content: 'image result',
          media: [
            {
              mime_type: kind === 'unsupported' ? 'text/plain' : 'image/png',
              uri: pathToFileURL(file).href,
            },
          ],
        }),
      )
      if (kind === 'missing') {
        // A native step can arrive before its media file; leave it pending
        // instead of committing an irreversible text-only replacement.
        expect(out).toEqual([])
        return
      }
      const content = out.at(-1).message.content[0].content
      expect(content[0]).toEqual({ type: 'text', text: 'image result' })
      if (kind === 'own step' || kind === 'oversized') {
        expect(content[1]).toEqual({
          type: 'image',
          source: {
            type: 'base64',
            media_type: 'image/png',
            data: (kind === 'oversized' ? Buffer.alloc(4 * 1024 * 1024 + 1) : Buffer.from('native-image')).toString(
              'base64',
            ),
          },
        })
        expect(diagnostic).not.toHaveBeenCalled()
      } else {
        expect(content[1]).toEqual({ type: 'text', text: 'Native tool media unavailable in the conversation journal.' })
        expect(diagnostic).toHaveBeenCalled()
      }
    },
  )

  it('maps a turn: user text, thinking, text, tool calls with their results and the response tokens', () => {
    const { rows: out } = project(
      stepLine('USER_INPUT', { source: 'USER_EXPLICIT', content: 'Read two files' }) +
        stepLine('PLANNER_RESPONSE', {
          model: 'invented-model',
          thinking: 'plan',
          content: 'Reading',
          input_tokens: 100,
          cache_read_tokens: 40,
          output_tokens: 7,
          tool_calls: [
            { name: 'view_file', args: { AbsolutePath: '/w/a.txt' } },
            { name: 'run_command', args: { CommandLine: 'false' } },
          ],
        }) +
        stepLine('VIEW_FILE', { content: 'alpha' }) +
        stepLine('RUN_COMMAND', { status: 'ERROR', error: 'failed', exit_code: 1 }) +
        stepLine('PLANNER_RESPONSE', { content: 'Done' }),
    )
    expect(out.map((r) => [r.type, r.subtype ?? null])).toEqual([
      ['user', null],
      ['assistant', null],
      ['system', 'api_usage'],
      ['user', null],
      ['user', null],
      ['assistant', null],
    ])
    expect(out[0].message.content).toEqual([{ type: 'text', text: 'Read two files' }])
    const [thinking, text, view, run] = out[1].message.content
    expect([thinking, text]).toEqual([
      { type: 'thinking', thinking: 'plan' },
      { type: 'text', text: 'Reading' },
    ])
    expect(view).toMatchObject({ type: 'tool_use', name: 'view_file', input: { AbsolutePath: '/w/a.txt' } })
    expect(out[3].message.content[0]).toEqual({ type: 'tool_result', tool_use_id: view.id, content: 'alpha' })
    expect(out[4].message.content[0]).toEqual({
      type: 'tool_result',
      tool_use_id: run.id,
      content: 'failed\nExit code: 1',
      is_error: true,
    })
    expect(out[2]).toMatchObject({
      engine: 'antigravity',
      model: 'invented-model',
      usage: { input_tokens: 100, cache_read_input_tokens: 40, output_tokens: 7 },
    })
    expect(isEngineUsageLine(out[2])).toBe(true)
    expect(isUsagelessItemLine(out[1])).toBe(true)
    expect(out[1].message.model).toBe('invented-model')
    // Usage hangs off the chain: the next entry follows the response, not the usage line.
    expect(out[3].parentUuid).toBe(out[1].uuid)
    expect(out.every((r) => lineEngine(r) === 'antigravity' && r.timestamp === '2026-12-01T00:00:00Z')).toBe(true)
  })

  it('reads a turn shaped like a live agy 1.5.20 one: wrapped request, encoded args, GENERIC result', () => {
    const { rows: out } = project(
      stepLine('USER_INPUT', {
        source: 'USER_EXPLICIT',
        content:
          '<USER_REQUEST>\nList the files\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is: x.\n</ADDITIONAL_METADATA>',
      }) +
        stepLine('PLANNER_RESPONSE', {
          input_tokens: 9000,
          cache_read_tokens: 0,
          output_tokens: 80,
          tool_calls: [
            {
              name: 'run_command',
              args: { CommandLine: '"ls -a"', WaitMsBeforeAsync: '5000', BypassSandbox: 'true', Raw: 'not json' },
            },
          ],
        }) +
        stepLine('GENERIC', {
          content:
            'Created At: 2026-12-01T00:00:01Z\nCompleted At: 2026-12-01T00:00:02Z\nCommand exited with code 0.\n\nCommand output:\na.txt\n',
        }),
    )
    expect(out[0].message.content).toEqual([{ type: 'text', text: 'List the files' }])
    expect(out[1].message.content[0].input).toEqual({
      CommandLine: 'ls -a',
      WaitMsBeforeAsync: 5000,
      BypassSandbox: true,
      Raw: 'not json',
    })
    expect(out[3].message.content[0]).toMatchObject({
      tool_use_id: out[1].message.content[0].id,
      content: 'Command exited with code 0.\n\nCommand output:\na.txt\n',
    })
  })
})
