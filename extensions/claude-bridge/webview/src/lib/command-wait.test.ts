import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// The waiters read live signals through `snapshot()`; drive that directly.
const initial: import('./command-model').BridgeState = {
  connectionStatus: 'connected',
  activeTabId: 't1', boundTabId: 't1',
  mcpLoading: false, promptReady: true, working: false,
  replayPct: null, entryCount: 10, segmentCount: 1,
  activeSegment: 0, archived: false, settling: false, compacting: false, busy: false, queued: 0,
}
const state = { ...initial }
// Replace the module WITHOUT loading the real one: it reads live signals, whose
// tree pulls `@bridge/storage` — unaliased in the repo-wide vitest config, so
// importing it here would fail to resolve there.
vi.mock('./command-state', () => ({ snapshot: () => ({ ...state }) }))

const { waitFor, waitForIdle, waitForChange } = await import('./command-wait')

function reset(): void {
  Object.assign(state, initial)
}

describe('command-wait', () => {
  beforeEach(reset)
  afterEach(() => vi.useRealTimers())

  it('finishes a tab switch on transcript binding and releases the fallback timer', async () => {
    vi.useFakeTimers()
    const { boundTabId } = await import('../signals/session-binding')
    state.boundTabId = null
    const done = vi.fn()
    void waitForIdle({ stableMs: 0 }, 't1').then(done)
    await vi.advanceTimersByTimeAsync(35)
    expect(done).not.toHaveBeenCalled()
    boundTabId.value = 't1'
    boundTabId.value = null
    boundTabId.value = 't1'
    state.boundTabId = 't1'
    await vi.advanceTimersByTimeAsync(0)
    boundTabId.value = null
    expect(done).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('fails on a missing chat by default and can explicitly wait through manual recovery', async () => {
    vi.useFakeTimers()
    const read = vi.spyOn(await import('./command-state'), 'snapshot')
    try {
      read.mockReturnValue({ ...state, resumeNotFound: true, busy: true })
      await expect(waitForIdle()).rejects.toMatchObject({ code: 'RESUME_NOT_FOUND' })
      expect(vi.getTimerCount()).toBe(0)
      const waiting = waitForIdle({ stableMs: 0, failOnRefusal: false })
      read.mockReturnValue({ ...state, resumeNotFound: false, busy: false })
      await vi.advanceTimersByTimeAsync(100)
      await expect(waiting).resolves.toMatchObject({ busy: false })
      expect(vi.getTimerCount()).toBe(0)
    } finally { read.mockRestore() }
  })

  it('allows ordinary waits to continue through automatic reconnection', async () => {
    vi.useFakeTimers()
    const snapshot = await import('./command-state')
    const read = vi.spyOn(snapshot, 'snapshot')
    try {
      read.mockReturnValueOnce({ ...state, busy: true, refusal: 'session-limit' })
      const waiting = waitForIdle({ stableMs: 0 })
      await vi.advanceTimersByTimeAsync(100)
      await expect(waiting).resolves.toMatchObject({ busy: false })
    } finally { read.mockRestore() }
  })

  it('resolves once the predicate holds', async () => {
    state.entryCount = 42
    const s = await waitFor((st) => st.entryCount === 42, 1000)
    expect(s.entryCount).toBe(42)
  })

  it('rejects with the observed state, so a timeout is diagnosable', async () => {
    await expect(waitFor((s) => s.entryCount === 999, 200)).rejects.toThrow(/timed out.*entryCount/s)
  })

  it('waitForChange resolves only once the field actually moves', async () => {
    const p = waitForChange('entryCount', 2000)
    setTimeout(() => { state.entryCount = 11 }, 150)
    await expect(p).resolves.toMatchObject({ entryCount: 11 })
  })

  // The bug this whole module exists for: a compaction ends its turn (busy
  // false) and only THEN rebuilds the store. Stopping at the turn boundary reads
  // a half-built view.
  it('does not settle while the view is still rebuilding', async () => {
    let resolved = false
    const p = waitForIdle({ stableMs: 300, timeoutMs: 5000 }).then((s) => { resolved = true; return s })
    // Churn the entry count past the stable window a few times.
    for (let i = 0; i < 4; i++) {
      await new Promise((r) => setTimeout(r, 150))
      state.entryCount++
    }
    expect(resolved).toBe(false)
    const s = await p
    expect(s.entryCount).toBe(14)
  })

  it('starts the quiet interval only after delivery stops being busy', async () => {
    vi.useFakeTimers()
    state.busy = true
    let resolved = false
    const wait = waitForIdle({ stableMs: 300 }).then(() => { resolved = true })
    await vi.advanceTimersByTimeAsync(500)
    state.busy = false
    await vi.advanceTimersByTimeAsync(200)
    expect(resolved).toBe(false)
    await vi.advanceTimersByTimeAsync(200)
    await wait
  })

  it('does not settle while busy even if nothing is changing', async () => {
    state.busy = true
    await expect(waitForIdle({ stableMs: 100, timeoutMs: 400 })).rejects.toThrow(/timed out/)
  })
})
