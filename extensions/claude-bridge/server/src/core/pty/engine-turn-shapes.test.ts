// The rows one turn of each engine gives the chat, as the real projectors write
// them: Claude's own CLI lines, a recorded Codex app-server trace, Antigravity
// step lines. The chat library's turn-steps tests fold these very rows
// (webview/src/components/jsonl-viewer/__fixtures__/engine-turns.json); this
// test keeps that file equal to what the projectors write today.
// BRIDGE_UPDATE_ENGINE_TURNS=1 rewrites it.
import { project, stepLine } from './antigravity-test-env.test-support'
import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { GATE_TRACE, loadTrace, notifications, threadByPrompt } from '../codex/fixtures/load'
import { CodexEventNormalizer } from '../codex/normalize'
import { CodexTranscriptProjector } from '../codex/transcript'

const SHAPES = path.resolve(__dirname, '../../../../webview/src/components/jsonl-viewer/__fixtures__/engine-turns.json')
const BOOKKEEPING = new Set(['api_usage', 'engine_cost', 'engine_context'])
const chatRows = (rows: Array<{ subtype?: unknown }>) => rows.filter((row) => !BOOKKEEPING.has(String(row.subtype)))

function claudeTurn(): unknown[] {
  return fs
    .readFileSync(path.join(__dirname, 'fixtures', 'claude-cli-lines.jsonl'), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))
}

function codexTurn(): unknown[] {
  const trace = loadTrace(GATE_TRACE)
  const threadId = threadByPrompt(trace)['probe-a']!
  const normalizer = new CodexEventNormalizer(() => 0)
  const projector = new CodexTranscriptProjector('/work/ws')
  projector.project({ kind: 'session.started', threadId, at: 0, engine: 'codex', model: 'gpt-5.5', resumed: false })
  return chatRows(
    notifications(trace)
      .filter((f) => f.params?.threadId === threadId)
      .flatMap((f) => normalizer.normalize(f.method, f.params, f.emittedAtMs))
      .flatMap((e) => projector.project(e)),
  )
}

function antigravityTurn(): unknown[] {
  const at = (s: number) => new Date(Date.UTC(2026, 11, 1, 0, 0, s)).toISOString()
  return chatRows(
    project(
      stepLine('USER_INPUT', { step_index: 0, source: 'USER', content: 'Read the notes.', created_at: at(0) }) +
        stepLine('PLANNER_RESPONSE', {
          step_index: 1,
          thinking: 'The notes are in notes.md.',
          tool_calls: [{ name: 'view_file', args: { AbsolutePath: '/work/notes.md' } }],
          created_at: at(2),
        }) +
        stepLine('VIEW_FILE', { step_index: 2, content: 'notes body', created_at: at(5) }) +
        stepLine('PLANNER_RESPONSE', { step_index: 3, content: 'The notes say FALCON.', created_at: at(9) }),
    ).rows,
  )
}

it('keeps the engine turn shapes the chat library folds equal to what the projectors write', () => {
  const shapes = { claude: claudeTurn(), codex: codexTurn(), antigravity: antigravityTurn() }
  const text = `${JSON.stringify(shapes, null, 1)}\n`
  if (process.env.BRIDGE_UPDATE_ENGINE_TURNS === '1') fs.writeFileSync(SHAPES, text)
  expect(JSON.parse(fs.readFileSync(SHAPES, 'utf8'))).toEqual(JSON.parse(text))
})
