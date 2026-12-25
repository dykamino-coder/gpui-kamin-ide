import { capabilitiesOf } from '@kamin/bridge-contracts/engine-capabilities'
import fs from 'node:fs'
import path from 'node:path'
import { expect } from 'vitest'

import type { PtySession } from '../types/pty'
import { prepareMessageFile } from '../pty/message-file'
import { computeProjectSlug } from '../conversation/native-paths'

export async function checkEngineNeighbours(
  rpc: Parameters<typeof checkProjectCalls>[0],
  seed: (token: string, id: string, conversation: string, prompt: string) => string,
  session: (id: string, token: string, dir: string, conversation: string) => PtySession,
  projects: string,
) {
  const token = 'engine-matrix'
  const engines = ['claude', 'codex', 'antigravity'] as const
  for (const engine of engines) {
    const id = 'history-' + engine
    const dir = seed(token, id, id, 'question-' + engine)
    session(id, token, dir, id).engine = engine
    const file = path.join(projects, computeProjectSlug(dir), id + '.jsonl')
    const receipt = await prepareMessageFile(dir, 'x'.repeat(22000) + '\nпоследняя строка ' + engine)
    const request = { type: 'user', timestamp: '2026-10-20T10:00:30.000Z', message: { role: 'user', content: receipt } }
    fs.appendFileSync(file, JSON.stringify(request) + '\n')
    const row = {
      type: 'assistant',
      ...(capabilitiesOf(engine)?.hookMark === null ? {} : { engine }),
      timestamp: '2026-10-20T10:01:00.000Z',
      message: { role: 'assistant', model: 'test-' + engine, content: [{ type: 'text', text: 'answer-' + engine }] },
    }
    fs.appendFileSync(file, JSON.stringify(row) + '\n')
  }
  for (const reader of engines) {
    const caller = 'history-' + reader
    const call = async (name: string, args = {}) => {
      const { result } = await rpc(caller, 'tools/call', { name, arguments: args })
      expect(result.isError).not.toBe(true)
      return result.content![0]!.text
    }
    const list = JSON.parse(await call('project_sessions_list')).conversations
    expect(list).toHaveLength(3)
    for (const writer of engines) {
      if (reader === writer) continue
      const session_id = 'history-' + writer
      expect.soft(list).toContainEqual(expect.objectContaining({ session_id, engine: writer, self: false }))
      const marker = 'последняя строка ' + writer
      expect(await call('project_session_search', { query: marker, kinds: ['user'] })).toContain(session_id)
      expect(await call('project_session_read', { session_id, kinds: ['user'], tail: 1, max_chars: 32000 })).toContain(
        marker,
      )
      const query = 'answer-' + writer
      expect(await call('project_session_search', { query })).toContain(session_id)
      const read = await call('project_session_read', { session_id, kinds: ['assistant'], tail: 1 })
      expect(read).toContain(query)
      expect(read).toContain('engine=' + writer)
      expect(read).not.toContain('question-')
    }
  }
}

interface Reply {
  result: { tools?: Array<{ name: string }>; content?: Array<{ text: string }>; isError?: boolean }
}

export async function checkProjectCalls(
  rpc: (id: string, method: string, params?: Record<string, unknown>) => Promise<Reply>,
  dir: string,
  mine: string,
  foreign: string,
): Promise<void> {
  fs.mkdirSync(dir, { recursive: true })
  const prompt = 'Проверка истории'
  const row = { type: 'user', message: { role: 'user', content: prompt }, timestamp: '2026-12-12T00:00:00Z' }
  fs.writeFileSync(path.join(dir, 'agent-sample.jsonl'), JSON.stringify(row) + '\n')
  fs.writeFileSync(path.join(dir, 'agent-sample.meta.json'), 'null')
  const tools = (await rpc('s-mine', 'tools/list')).result.tools!.map((t) => t.name)
  const agent = { session_id: mine, agent_id: 'sample' }
  const cases: [string, Record<string, unknown>, string][] = [
    ['project_sessions_list', {}, mine],
    ['project_session_read', agent, prompt],
    ['project_session_raw', agent, JSON.stringify(row)],
    ['project_session_search', { query: 'истории', include_subagents: true }, prompt],
    ['project_session_outline', agent, prompt],
    ['project_session_subagents', { session_id: mine }, prompt],
    ['project_session_brief', agent, prompt],
  ]
  for (const [name, args, expected] of cases) {
    expect(tools).toContain(name)
    const call = async (params: Record<string, unknown>) =>
      (await rpc('s-mine', 'tools/call', { name, arguments: params })).result
    const result = await call(args)
    expect(result.isError, name).not.toBe(true)
    const body = result.content!.map((c) => c.text).join('\n')
    expect(body, name).toContain(expected)
    expect(body).not.toContain(foreign)
    if (name === 'project_sessions_list') continue
    const other =
      name === 'project_session_search' ? await call({ query: 'private' }) : await call({ session_id: foreign })
    expect(JSON.stringify(other)).not.toContain('other user private text')
    if (name !== 'project_session_search') expect(other.isError, name).toBe(true)
  }
}
