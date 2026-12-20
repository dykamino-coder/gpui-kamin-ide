// A turn that an engine ended on an error names the error's kind on its chat row
// with Claude's own vocabulary (Claude writes `error: 'rate_limit'` on its usage
// limit message), so the chat shows a spent quota the same way for every engine.
// The texts are the engines' real quota answers kept in this repo's tests.
import { project, stepLine, root } from './antigravity-test-env.test-support'
import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { CodexEventNormalizer } from '../codex/normalize'
import { CodexTranscriptProjector } from '../codex/transcript'
import { AntigravityTranscript } from './antigravity-transcript'

const AGY_QUOTA =
  'Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 58h29m20s.'
const AGY_RAW = `generating and executing: transport error (ResourceExhausted, HTTP 429): ${AGY_QUOTA}`

function codexFailure(message: string) {
  const normalizer = new CodexEventNormalizer(() => 0)
  const projector = new CodexTranscriptProjector('/work/ws')
  return [
    normalizer.normalize('error', { threadId: 't', turnId: 'a', willRetry: false, error: { message } }, 1),
    normalizer.normalize(
      'turn/completed',
      { threadId: 't', turn: { id: 'a', status: 'failed', items: [], error: { message } } },
      2,
    ),
  ]
    .flat()
    .flatMap((event) => projector.project(event))
    .filter((row) => row.level === 'error')
}

it('marks a ChatGPT usage limit as rate_limit and another failure by its own kind', () => {
  expect(codexFailure('You have hit your usage limit.')).toMatchObject([{ type: 'system', error: 'rate_limit' }])
  expect(codexFailure('stream disconnected before completion')).toMatchObject([{ type: 'system', error: 'unknown' }])
})

it('marks an Antigravity quota error as rate_limit, from a failed step and from the Stop hook', () => {
  const step = project(
    stepLine('ERROR_MESSAGE', { status: 'ERROR', error: 'Model quota exhausted', error_code: 'RESOURCE_EXHAUSTED' }),
  ).rows.filter((row) => row.level === 'error')
  expect(step).toMatchObject([{ type: 'system', error: 'rate_limit' }])

  const input = path.join(root, '.system_generated', 'logs', 'transcript.jsonl')
  const output = path.join(root, 'stop.jsonl')
  fs.writeFileSync(input, stepLine('USER_INPUT', { source: 'USER', content: 'hi' }))
  const transcript = new AntigravityTranscript(input, output, 'native', () => {})
  transcript.note('error', 'error', AGY_RAW)
  transcript.note('tools', 'info', 'note')
  const rows = fs
    .readFileSync(output, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
  const [failure, info] = rows.filter((row) => row.type === 'system')
  expect(failure).toMatchObject({ level: 'error', error: 'rate_limit', content: AGY_RAW })
  expect(info).toMatchObject({ level: 'info', content: 'note' })
  expect(info).not.toHaveProperty('error')
})
