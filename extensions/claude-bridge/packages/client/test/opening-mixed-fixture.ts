import type { SentRecord } from '../session/sent-record.js'

/** A conversation long enough for the oldest task and child to be out of
 * the recent window. Positions use the byte lengths of these ASCII records. */
export function mixedHistory(id = 3, turns = 750, compact = 600): SentRecord[] {
  const rows: SentRecord[] = []
  let pos = 0
  function add(fields: object) {
    const n = rows.length + 1
    const row = {
      uuid: id + '-' + n, parentUuid: n === 1 ? null : id + '-' + (n - 1),
      timestamp: new Date(1700000000000 + n * 1000).toISOString(), ...fields,
    }
    const start = pos
    pos += JSON.stringify(row).length + 1
    rows.push({ ...row, _ord: n, _pos: start, _posEnd: pos } as SentRecord)
  }
  function prompt(text: string) {
    add({ type: 'user', message: { role: 'user', content: text } })
  }
  function answer(...content: object[]) {
    add({ type: 'assistant', message: {
      id: 'answer-' + rows.length, model: 'claude-sonnet-4-6', role: 'assistant', content,
      usage: { input_tokens: 112 + rows.length, output_tokens: 43, cache_read_input_tokens: 4100 },
    } })
  }
  const call = (name: string, input: object) => ({ type: 'tool_use', name, id: 'call-' + rows.length, input })
  function result(content: string, extra = {}) {
    add({ type: 'user', message: { role: 'user', content: [
      { type: 'tool_result', tool_use_id: 'call-' + (rows.length - 1), content },
    ] }, ...extra })
  }
  for (let turn = 0; turn < turns; turn++) {
    if (turn === compact) {
      add({ type: 'system', subtype: 'compact_boundary', compactMetadata: { trigger: 'auto', preTokens: 94000 } })
      add({ type: 'user', isCompactSummary: true, message: { role: 'user', content: 'Retain the outstanding route checks.' } })
    }
    prompt('Check route ' + turn + ' from the station to the coast.')
    if (turn !== compact) {
      if (turn === 1) {
        answer(call('TaskCreate', { subject: 'Check all routes', description: 'Include ferry connections' }))
        result('Task #1 created successfully')
      } else if (turn === 9) {
        answer(call('TaskUpdate', { taskId: '1', status: 'in_progress' }))
        result('Updated task #1')
      } else if (turn % 73 === 2) {
        answer(call('Agent', { description: 'Check timetable ' + turn, subagent_type: 'Explore', prompt: 'Compare transfers.' }))
        result('agentId: route' + turn, { toolUseResult: { status: 'completed', agentId: 'route' + turn, totalTokens: 95 } })
      } else {
        answer(call('Read', { file_path: 'timetables/routes-' + turn + '.txt' }))
        result('Station to harbour. Transfer via the north platform. '.repeat(43))
      }
    }
    answer(call('Read', { file_path: 'connections/' + turn + '.txt' }))
    result('Connection takes seven minutes. '.repeat(40))
    answer({ type: 'text', text: 'T' + id + ' row ' + (rows.length + 1) + ' Morning train to the coast.' })
  }
  return rows
}
