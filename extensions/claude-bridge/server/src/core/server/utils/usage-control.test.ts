import { EventEmitter } from 'node:events'
import { beforeEach, expect, it, vi } from 'vitest'

const fake = vi.hoisted(() => ({ process: null as any }))
vi.mock('node:child_process', () => ({ spawn: vi.fn(() => fake.process) }))
beforeEach(() => {
  const proc = new EventEmitter() as any
  proc.stdout = new EventEmitter()
  proc.stderr = new EventEmitter()
  proc.stdin = Object.assign(new EventEmitter(), { write: vi.fn() })
  proc.kill = vi.fn()
  fake.process = proc
})
const reply = (id: string, data: unknown) =>
  fake.process.stdout.emit(
    'data',
    Buffer.from(
      JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: id, response: data } }) +
        '\n',
    ),
  )

it('reads real 2.1.328 control usage without a user/model turn, retaining exact resets and server model names', async () => {
  const { captureControlUsage } = await import('./usage-control')
  const result = captureControlUsage('claude', {})
  reply('initialize', {})
  reply('version', { version: '2.1.328' })
  reply('usage', {
    rate_limits_available: true,
    rate_limits: {
      five_hour: { utilization: 23, resets_at: '2026-12-03T07:00:00Z' },
      seven_day: { utilization: 53, resets_at: '2026-12-08T07:00:00.141915+00:00' },
      model_scoped: [{ display_name: 'Fable', utilization: 34, resets_at: '2026-12-08T07:00:00.142209+00:00' }],
    },
  })
  const data = await result
  expect(data.windows).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: 'five_hour', percent: 23, resetsAt: '2026-12-03T07:00:00.000Z' }),
      expect.objectContaining({
        id: 'seven_day_model:fable',
        model: 'Fable',
        percent: 34,
        resetsAt: '2026-12-08T07:00:00.142Z',
      }),
    ]),
  )
  expect(data.source).toBe('control')
  const requests = fake.process.stdin.write.mock.calls.map(([line]: [string]) => JSON.parse(line))
  expect(requests.map((r: any) => r.request.subtype)).toEqual(['initialize', 'get_binary_version', 'get_usage'])
  expect(requests.every((r: any) => r.type === 'control_request')).toBe(true)
  expect(fake.process.kill).toHaveBeenCalledOnce()
})

it('explains a null 5-hour window instead of inventing an empty bar or hiding the other limits', async () => {
  const { captureControlUsage } = await import('./usage-control')
  const result = captureControlUsage('claude', {})
  reply('initialize', {})
  reply('usage', {
    rate_limits_available: true,
    rate_limits: { five_hour: null, seven_day: { utilization: 53, resets_at: '2026-12-08T07:00:00Z' } },
  })
  expect(await result).toMatchObject({
    state: 'partial',
    reason: '5-hour limit is not reported by Claude Code (rate_limits.five_hour is null)',
    windows: [expect.objectContaining({ id: 'seven_day', percent: 53 })],
  })
})

it('rejects control errors without exposing arbitrary subprocess output', async () => {
  const { captureControlUsage } = await import('./usage-control')
  const result = captureControlUsage('claude', {})
  fake.process.stdout.emit(
    'data',
    Buffer.from(
      JSON.stringify({
        type: 'control_response',
        response: { subtype: 'error', request_id: 'initialize', error: 'private-token' },
      }) + '\n',
    ),
  )
  await expect(result).rejects.toThrow('Claude usage control request failed')
  expect(fake.process.kill).toHaveBeenCalledOnce()
})

it('drains a split UTF-8 usage reply after process exit without killing the old PID', async () => {
  const { captureControlUsage } = await import('./usage-control')
  const result = captureControlUsage('claude', {})
  reply('initialize', {})
  const model = 'Модель'
  const usage = {
    rate_limits_available: true,
    rate_limits: { model_scoped: [{ display_name: model, utilization: 12 }] },
  }
  const frame = Buffer.from(
    JSON.stringify({
      type: 'control_response',
      response: { subtype: 'success', request_id: 'usage', response: usage },
    }) + '\n',
  )
  const split = frame.indexOf(model) + 1
  fake.process.stdout.emit('data', frame.subarray(0, split))
  fake.process.emit('exit', 0)
  fake.process.stdout.emit('data', frame.subarray(split))
  fake.process.emit('close', 0)
  expect((await result).windows[0]?.model).toBe(model)
  expect(fake.process.kill).not.toHaveBeenCalled()
})

it('stops a failed output stream once and discards late replies', async () => {
  const { captureControlUsage } = await import('./usage-control')
  const result = captureControlUsage('claude', {})
  fake.process.stdout.emit('error', new Error('private-pipe-details'))
  reply('initialize', {})
  fake.process.emit('close', 1)
  await expect(result).rejects.toThrow('Claude usage control request failed')
  expect(fake.process.stdin.write).toHaveBeenCalledOnce()
  expect(fake.process.kill).toHaveBeenCalledOnce()
})
