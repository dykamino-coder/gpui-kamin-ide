import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const f = vi.hoisted(() => ({ leave: [] as (() => void)[] }))
vi.mock('preact/hooks', () => ({
  useRef: (current: unknown) => ({ current }),
  useState: (value: unknown) => [value, vi.fn()],
  useEffect: (setup: () => () => void) => f.leave.push(setup()),
}))
import { MIC_TEST_MS, useMicTest } from './useMicTest'

const track = { stop: vi.fn() }
const closed = vi.fn()
const getUserMedia = vi.fn()
class Recorder {
  state = 'inactive'
  mimeType = 'audio/webm'
  ondataavailable = (_event: { data: Blob }): void => {}
  onstop = (): void => {}
  start(): void { this.state = 'recording' }
  stop(): void { this.state = 'inactive'; this.ondataavailable({ data: new Blob(['sound']) }); this.onstop() }
}
const recorded = vi.fn(), failed = vi.fn()
const settle = () => vi.advanceTimersByTimeAsync(0)

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  getUserMedia.mockReset().mockResolvedValue({ getTracks: () => [track] })
  vi.stubGlobal('window', new EventTarget())
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } })
  vi.stubGlobal('MediaRecorder', Recorder)
  vi.stubGlobal('requestAnimationFrame', () => 1)
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
  vi.stubGlobal('AudioContext', class {
    createAnalyser() { return { frequencyBinCount: 32, getByteFrequencyData() {} } }
    createMediaStreamSource() { return { connect() {} } }
    close = async () => { closed() }
  })
})
afterEach(() => { f.leave.splice(0).forEach(leave => leave()); vi.useRealTimers(); vi.unstubAllGlobals() })

it('records until the second click and lets the microphone go', async () => {
  const mic = useMicTest(recorded, failed)
  mic.toggle()
  await settle()
  expect(track.stop).not.toHaveBeenCalled()
  mic.toggle()
  expect(recorded).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ size: 5, type: 'audio/webm' }))
  expect([track.stop.mock.calls.length, closed.mock.calls.length]).toEqual([1, 1])
})

it.each([
  ['the page goes away', () => window.dispatchEvent(new Event('pagehide')), 0],
  ['the settings are closed', () => f.leave.splice(0).forEach(leave => leave()), 0],
  ['the time is up', () => vi.advanceTimersByTime(MIC_TEST_MS), 1],
])('lets the microphone go when %s', async (_when, happen, recordings) => {
  useMicTest(recorded, failed).toggle()
  await settle()
  happen()
  expect(track.stop).toHaveBeenCalledOnce()
  expect(recorded).toHaveBeenCalledTimes(recordings)
})

it('starts no second recording while the browser asks, and frees a late answer', async () => {
  let allow!: (stream: unknown) => void
  getUserMedia.mockReturnValue(new Promise(resolve => { allow = resolve }))
  const mic = useMicTest(recorded, failed)
  mic.toggle()
  mic.toggle()
  expect(getUserMedia).toHaveBeenCalledOnce()
  allow({ getTracks: () => [track] })
  await settle()
  expect(track.stop).toHaveBeenCalledOnce()
  expect([recorded.mock.calls.length, failed.mock.calls.length]).toEqual([0, 0])
})

it('says why there is no recording and can start again', async () => {
  getUserMedia.mockRejectedValueOnce(Object.assign(new Error('denied'), { name: 'NotAllowedError' }))
  const mic = useMicTest(recorded, failed)
  mic.toggle()
  await settle()
  expect(failed).toHaveBeenCalledWith(expect.stringContaining('Allow microphone access'))
  mic.toggle()
  expect(getUserMedia).toHaveBeenCalledTimes(2)
})
