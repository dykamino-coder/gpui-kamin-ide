import assert from 'node:assert/strict'
import { test } from 'node:test'
import { observeFiles, sequence, verifyFiles } from './live-files.mjs'

function sample(mutate = () => {}) {
  const file = '/workspace/file.txt'
  const inputs = [
    { file_path: file, content: 'before\n' }, { file_path: file },
    { file_path: file, old_string: 'before', new_string: 'after' }, { file_path: file },
    { path: '/workspace', pattern: 'file.txt' },
    { path: '/workspace', glob: 'file.txt', pattern: 'after', output_mode: 'files_with_matches' },
  ]
  const outputs = ['written', '1\tbefore\n2\t', 'edited', '1\tafter\n2\t', file, 'Found 1 file\n' + file]
  const events = sequence.flatMap((toolName, i) => {
    const call = { toolName, requestId: String(i), input: inputs[i] }
    return [{ ...call, status: 'pending' }, { ...call, status: 'completed', durationMs: i,
      result: { content: [{ type: 'text', text: outputs[i] }] } }]
  })
  mutate(events)
  let send
  const bridge = { onMcpActivity(fn) { send = fn; return () => { send = null } } }
  const observer = observeFiles({ tab: 'current', file, before: 'before', after: 'after', tools: sequence, bridge })
  send('other', events[0])
  send('current', { toolName: 'ToolSearch' })
  for (const event of events) send('current', event)
  const result = observer.finish()
  assert.equal(send, null)
  return verifyFiles(result)
}

test('parallel searches can complete out of order and expose only timings', () => {
  const timings = sample(e => e.splice(8, 4, e[8], e[10], e[11], e[9]))
  assert.deepEqual(timings.map(t => t.clientAndDeliveryMs), [0, 1, 2, 3, 5, 4])
  assert.ok(timings.every(t => Object.keys(t).length === 2))
})

test('rejects stale reads, wrong targets, unrelated matches and errors', () => {
  for (const change of [
    e => e[7].result = e[3].result,
    e => e[5].input.file_path += '.bak',
    e => e[1].input.content = 'before',
    e => e[9].result.content[0].text += '.bak',
    e => e[11].input.pattern = 'before',
    e => e[11].result.isError = true,
    e => e[1].result.content[0].text = 'Error: denied',
  ]) assert.throws(() => sample(change), /FILE_/)
})

test('rejects missing, duplicate, misordered or unpaired requests and invalid durations', () => {
  for (const change of [
    e => e.pop(),
    e => e[7].requestId = e[3].requestId,
    e => e[6].requestId = e[7].requestId = e[3].requestId,
    e => e.splice(2, 4, e[4], e[5], e[2], e[3]),
    e => e[3].durationMs = -1,
  ]) assert.throws(() => sample(change), /FILE_/)
})
