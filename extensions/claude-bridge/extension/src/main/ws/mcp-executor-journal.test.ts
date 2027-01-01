// The client library's durable task journal (@kamin/bridge-client/node), across real processes.
// It stays in the extension: the cross-process case bundles the journal with this application's esbuild.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { McpExecutorJournal } from '@kamin/bridge-client/node'
import { EXECUTOR_LIMITS, McpTaskExecutor } from '@kamin/bridge-client/host'
import type { McpOutcome } from '@kamin/bridge-client/host'
import { heldOnce } from '@kamin/bridge-host/held-file.test-support'

let directory: string
let journal: McpExecutorJournal
const limits = { ...EXECUTOR_LIMITS }
beforeEach(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), 'kamin-executor-contract-'))
  journal = new McpExecutorJournal(directory)
})
afterEach(async () => {
  vi.restoreAllMocks()
  Object.assign(EXECUTOR_LIMITS, limits)
  if (!directory.startsWith(path.join(os.tmpdir(), 'kamin-executor-contract-'))) throw new Error('Unexpected test directory')
  await fs.rm(directory, { recursive: true, force: true })
})
const outcome = (requestId = 'task'): Extract<McpOutcome, { type: 'mcp:response' }> => ({ type: 'mcp:response', requestId, result: { exitCode: 0, content: [{ type: 'text', text: 'effect committed' }] } })
const deferred = () => { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done }); return { promise, resolve } }
it.each(['link', 'rename', 'unlink'] as const)('records a task while a scanner holds its file (%s)', async call => {
  const held = heldOnce(call)
  expect(await journal.claim('owner', 'task')).toMatchObject({ state: 'new' })
  await journal.complete('owner', outcome())
  expect(held()).toBeGreaterThan(0)
  expect(await new McpExecutorJournal(directory).claim('owner', 'task')).toMatchObject({ state: 'completed' })
})
it('allows exactly one independent process to execute the same receipt key', async () => {
  const fixture = path.join(directory, 'journal.mjs')
  const effect = path.join(directory, 'effect.txt')
  await build({ entryPoints: [fileURLToPath(new URL('../../../../packages/client/node.ts', import.meta.url))], bundle: true, platform: 'node', format: 'esm', outfile: fixture })
  const source = `
    import { McpExecutorJournal } from ${JSON.stringify(pathToFileURL(fixture).href)};
    import { appendFile } from 'node:fs/promises';
    const journal = new McpExecutorJournal(${JSON.stringify(directory)});
    const identity = await journal.id();
    process.once('message', async () => {
      try {
        const claim = await journal.claim('owner', 'same-task');
        if (claim.state === 'new') await appendFile(${JSON.stringify(effect)}, 'executed\\n');
        process.send({ state: claim.state, identity });
      } catch (error) { console.error(error); process.exitCode = 1; }
      finally { process.disconnect(); }
    });
    process.send('ready');
  `
  const children = Array.from({ length: 2 }, () => spawn(process.execPath, ['--input-type=module', '--eval', source], { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] }))
  try {
    const ready = children.map(child => new Promise<void>((resolve, reject) => {
      child.once('message', message => message === 'ready' ? resolve() : reject(new Error('Unexpected child message')))
      child.once('error', reject)
      child.once('exit', code => { if (code) reject(new Error('Child exited: ' + code)) })
    }))
    const exited = children.map(child => new Promise<void>((resolve, reject) => {
      let errors = ''
      child.stderr!.on('data', data => { errors += String(data) })
      child.once('exit', code => code === 0 ? resolve() : reject(new Error(errors || 'Child exited: ' + code)))
    }))
    await Promise.all(ready)
    const results = children.map(child => new Promise<{ state: string; identity: string }>(resolve => child.once('message', resolve)))
    for (const child of children) child.send('claim')
    const claims = await Promise.all(results)
    await Promise.all(exited)
    expect(claims.map(claim => claim.identity)).toEqual([claims[0]!.identity, claims[0]!.identity])
    expect(claims.filter(claim => claim.state === 'new')).toHaveLength(1)
    // The other claimant sees the winner's run: indeterminate while the winner lives, lost once it has exited.
    expect(claims.find(claim => claim.state !== 'new')?.state).toMatch(/^(indeterminate|lost)$/)
    expect(await fs.readFile(effect, 'utf8')).toBe('executed\n')
  } finally {
    for (const child of children) if (child.exitCode === null) child.kill()
  }
}, 15_000)

it.each(['simultaneous', 'winner-running', 'winner-completed'] as const)(
  'excludes independent journal instances at the final receipt key: %s', async order => {
    const other = new McpExecutorJournal(directory)
    const [firstId, secondId] = await Promise.all([journal.id(), other.id()])
    expect(firstId).toBe(secondId)
    const first = journal.claim('owner', 'task')
    if (order !== 'simultaneous') await first
    if (order === 'winner-completed') await journal.complete('owner', outcome())
    const claims = await Promise.all([first, other.claim('owner', 'task')])
    expect(claims.filter(claim => claim.state === 'new')).toHaveLength(1)
    expect(claims.find(claim => claim.state !== 'new')?.state).toBe(order === 'winner-completed' ? 'completed' : 'indeterminate')
    if (order !== 'winner-completed') await (claims[0]?.state === 'new' ? journal : other).complete('owner', outcome())
    expect(await other.status('owner', 'task')).toMatchObject({ state: 'completed', outcome: outcome() })
  },
)

it.each(['empty', 'partial', 'synced', 'published'] as const)('cleans staging left by a crashed writer at %s without losing final receipts', async phase => {
  await journal.id()
  EXECUTOR_LIMITS.bytes = EXECUTOR_LIMITS.resultBytes + 8192
  // The process exits immediately after the selected persistence boundary.
  const child = spawn(process.execPath, ['--input-type=module', '--eval', `
    import { open, link } from 'node:fs/promises';
    import { createHash, randomUUID } from 'node:crypto';
    const target = ${JSON.stringify(directory)} + '/' + createHash('sha256').update(JSON.stringify(['owner', 'old'])).digest('hex') + '.json';
    const temporary = target + '.' + process.pid + '.' + randomUUID() + '.tmp';
    const file = await open(temporary, 'wx');
    if (${JSON.stringify(phase)} !== 'empty') await file.writeFile(JSON.stringify({ owner: 'owner', requestId: 'old', state: 'acknowledged' }).padEnd(8193));
    if (${JSON.stringify(phase)} === 'synced' || ${JSON.stringify(phase)} === 'published') await file.sync();
    await file.close();
    if (${JSON.stringify(phase)} === 'published') await link(temporary, target);
  `], { stdio: ['ignore', 'ignore', 'pipe'] })
  await new Promise<void>((resolve, reject) => { child.once('error', reject); child.once('exit', code => code === 0 ? resolve() : reject(new Error('Crash fixture failed: ' + code))) })
  journal = new McpExecutorJournal(directory)
  expect(await journal.claim('owner', 'task')).toEqual({ state: 'new' })
  expect((await fs.readdir(directory)).filter(name => name.endsWith('.tmp'))).toEqual([])
  if (phase === 'published') expect(await journal.status('owner', 'old')).toEqual({ state: 'acknowledged' })
})

it('preserves a live writer staging file while removing legacy staging and retries failed cleanup', async () => {
  await journal.id()
  const live = path.join(directory, 'identity.json.' + process.pid + '.11111111-1111-4111-8111-111111111111.tmp')
  const legacy = path.join(directory, 'identity.json.22222222-2222-4222-8222-222222222222.tmp')
  await fs.writeFile(live, 'writer still publishing')
  await fs.writeFile(legacy, Buffer.alloc(8193))
  const unlink = fs.unlink.bind(fs)
  const fault = vi.spyOn(fs, 'unlink').mockImplementation(async file => {
    if (String(file) === legacy) throw Object.assign(new Error('cleanup EIO'), { code: 'EIO' })
    return unlink(file)
  })
  journal = new McpExecutorJournal(directory)
  await expect(journal.id()).rejects.toThrow('cleanup EIO')
  fault.mockRestore()
  await journal.id()
  expect(await fs.readFile(live, 'utf8')).toBe('writer still publishing')
  await expect(fs.stat(legacy)).rejects.toMatchObject({ code: 'ENOENT' })
})

it.each(['running', 'completed', 'acknowledged', 'missing'] as const)(
  'answers status without admitting or re-executing a %s command', async state => {
    const executor = new McpTaskExecutor(journal)
    const executorId = await executor.id()
    if (state !== 'missing') await journal.claim('owner', 'task')
    if (state === 'completed' || state === 'acknowledged') await journal.complete('owner', outcome())
    if (state === 'acknowledged') await journal.acknowledge('owner', 'task')
    const send = vi.fn()
    const deliver = vi.fn(async (value: McpOutcome) => value)
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const before = await fs.readdir(directory)
    for (let retry = 0; retry < 5; retry++)
      await executor.status({ type: 'mcp:task-status', taskOwner: 'owner', requestId: 'task', executorId },
        { owner: 'owner', sessionId: 's', current: () => true, send, deliver })
    expect(await fs.readdir(directory)).toEqual(before)
    if (state === 'completed') expect(deliver).toHaveBeenCalledWith(expect.objectContaining(outcome()))
    else expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ state: state === 'missing' ? 'indeterminate' : state }))
  },
)

it.each(['running', 'completed', 'acknowledged'] as const)(
  'keeps the executor identity and %s execution fact across every restart', async state => {
    const identity = await journal.id()
    expect(await journal.claim('owner', 'task')).toEqual({ state: 'new' })
    const cancelled = vi.fn()
    journal.attachCancellation('owner', 'task', cancelled)
    journal.cancel('other', 'task')
    expect(cancelled).not.toHaveBeenCalled()
    journal.cancel('owner', 'task')
    expect(cancelled).toHaveBeenCalledOnce()
    expect(await journal.claim('owner', 'task')).toEqual({ state: 'running' })
    const saved = state === 'running' ? undefined : await journal.complete('owner', outcome())
    if (state === 'acknowledged') await journal.acknowledge('owner', 'task')
    for (let restart = 0; restart < 3; restart++) {
      journal = new McpExecutorJournal(directory)
      expect(await journal.id()).toBe(identity)
      expect(await journal.claim('owner', 'task')).toEqual(state === 'completed'
        ? { state, outcome: saved } : { state: state === 'running' ? 'indeterminate' : state })
      // A different task owner cannot acquire or cancel this owner's command.
      expect(await journal.claim('other-' + restart, 'task')).toEqual({ state: 'new' })
    }
  },
)

it.each(['claim', 'outcome', 'acknowledgement'] as const)(
  'never admits a side effect or forgets a result after a failed %s write', async stage => {
    await journal.id()
    if (stage !== 'claim') await journal.claim('owner', 'task')
    if (stage === 'acknowledgement') await journal.complete('owner', outcome())
    const rename = vi.spyOn(fs, stage === 'claim' ? 'link' : 'rename').mockRejectedValueOnce(new Error('disk unavailable'))
    if (stage === 'claim') {
      await expect(journal.claim('owner', 'task')).rejects.toThrow('disk unavailable')
      rename.mockRestore()
      expect(await journal.claim('owner', 'task')).toEqual({ state: 'new' })
    } else if (stage === 'outcome') {
      await expect(journal.complete('owner', outcome())).rejects.toThrow('disk unavailable')
      rename.mockRestore()
      // Re-offer retries the saved factual result, not execution.
      expect(await journal.claim('owner', 'task')).toMatchObject({ state: 'completed', outcome: outcome() })
      expect(await journal.complete('owner', { ...outcome(), result: 'late cancellation' })).toMatchObject(outcome())
    } else {
      await expect(journal.acknowledge('owner', 'task')).rejects.toThrow('disk unavailable')
      rename.mockRestore()
      journal = new McpExecutorJournal(directory)
      expect(await journal.claim('owner', 'task')).toMatchObject({ state: 'completed', outcome: outcome() })
      await journal.acknowledge('owner', 'task')
      expect(await journal.claim('owner', 'task')).toEqual({ state: 'acknowledged' })
    }
  },
)

it.each(['unreadable', 'corrupt'] as const)('keeps %s receipts unresolved while admitting unrelated work', async fault => {
  await journal.claim('owner', 'task')
  const receipt = (await fs.readdir(directory)).find(name => /^[a-f0-9]{64}\.json$/.test(name))!
  const file = path.join(directory, receipt)
  const original = await fs.readFile(file, 'utf8')
  const read = fs.readFile.bind(fs)
  if (fault === 'corrupt') await fs.writeFile(file, 'null')
  else vi.spyOn(fs, 'readFile').mockImplementation((...args: Parameters<typeof fs.readFile>) => {
    if (String(args[0]) === file) return Promise.reject(Object.assign(new Error('unreadable'), { code: 'EIO' }))
    return read(...args)
  })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  journal = new McpExecutorJournal(directory)
  expect(await journal.claim('owner', 'task')).toEqual({ state: 'indeterminate' })
  expect(await journal.claim('healthy', 'task')).toEqual({ state: 'new' })
  expect(console.warn).toHaveBeenCalled()
  vi.restoreAllMocks()
  await fs.writeFile(file, original)
  expect(await journal.claim('owner', 'task')).toEqual({ state: 'indeterminate' })
})

it('loads independent receipts concurrently within a bounded read budget and preserves replay order', async () => {
  for (let i = 0; i < 17; i++) {
    const id = String(i)
    await journal.claim('owner', id)
    await journal.complete('owner', outcome(id))
  }
  const names = (await fs.readdir(directory)).filter(name => /^[a-f0-9]{64}\.json$/.test(name))
  const expected = await Promise.all(names.map(async name => JSON.parse(await fs.readFile(path.join(directory, name), 'utf8')).requestId))
  let active = 0, peak = 0
  const read = fs.readFile.bind(fs), firstRead = deferred()
  vi.spyOn(fs, 'readFile').mockImplementation(async (...args: Parameters<typeof fs.readFile>) => {
    peak = Math.max(peak, ++active)
    try {
      if (String(args[0]).endsWith(names[0]!)) await firstRead.promise; else if (String(args[0]).endsWith(names[1]!)) firstRead.resolve()
      return await read(...args)
    } finally { active-- }
  })
  const recovered = await new McpExecutorJournal(directory).pending('owner')
  expect(recovered.map(entry => entry.requestId)).toEqual(expected)
  expect(peak).toBeGreaterThan(1)
  expect(peak).toBeLessThanOrEqual(8)
  expect(active).toBe(0)
})

it('saves a complete UTF-8 prefix without encoding the entire oversized response', async () => {
  const limit = Math.floor((EXECUTOR_LIMITS.resultBytes - 8192) / 6)
  const prefix = 'x'.repeat(limit - 1)
  const text = prefix + '😀' + 'я'.repeat(EXECUTOR_LIMITS.resultBytes)
  const encode = vi.spyOn(TextEncoder.prototype, 'encode')
  await journal.claim('owner', 'large')
  const saved = await journal.complete('owner', { ...outcome('large'), result: text })
  if (saved.type !== 'mcp:response') throw new Error('expected a completed response')
  const result = saved.result as { content: { text: string }[] }
  const head = result.content[0]!.text.split('\n')[0]!
  expect(head.length).toBe(prefix.length)
  expect(head.endsWith('x')).toBe(true)
  expect(encode.mock.calls.some(([input]) => input === text)).toBe(false)
  expect(Buffer.byteLength(JSON.stringify(saved))).toBeLessThan(EXECUTOR_LIMITS.resultBytes)
  const restored = await new McpExecutorJournal(directory).claim('owner', 'large')
  expect(restored).toMatchObject({ state: 'completed', outcome: saved })
})

it('releases result byte reservations on acknowledgement without forgetting stale offers', async () => {
  EXECUTOR_LIMITS.bytes = 2 * (EXECUTOR_LIMITS.resultBytes + 4096) + 1024
  await journal.claim('owner', 'a')
  await journal.claim('owner', 'b')
  await expect(journal.claim('owner', 'c')).rejects.toThrow('journal is full')
  const huge = { ...outcome('a'), result: { exitCode: 0, isError: false, content: [{ type: 'text', text: 'x'.repeat(EXECUTOR_LIMITS.resultBytes * 2) }] } } as McpOutcome
  expect(await journal.complete('owner', huge)).toMatchObject({ result: { exitCode: 0, isError: false, outputTruncated: true } })
  await journal.acknowledge('owner', 'a')
  journal = new McpExecutorJournal(directory)
  expect(await journal.claim('owner', 'a')).toEqual({ state: 'acknowledged' })
  expect(await journal.claim('owner', 'c')).toEqual({ state: 'new' })
})

it.each(['result-ack', 'receipt-ack', 'cleanup-failure'] as const)(
  'reconciles retained outcomes across restart and lost %s without an offer', async boundary => {
    let executor = new McpTaskExecutor(journal)
    const executorId = await executor.id()
    await journal.claim('owner', 'task')
    await executor.complete({ ...outcome(), taskOwner: 'owner', executorId })
    const deliver = vi.fn(async (value: McpOutcome) => value)
    const send = vi.fn()
    const transport = { owner: 'owner', sessionId: 'new-session', current: () => true, send, deliver }
    if (boundary !== 'result-ack') await executor.acknowledge({ type: 'mcp:result-ack', sessionId: 'old-session', requestId: 'task', taskOwner: 'owner', executorId, accepted: true }, 'owner')
    executor = new McpTaskExecutor(new McpExecutorJournal(directory))
    await executor.reconcile({ ...transport, owner: 'other' })
    expect(deliver).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
    await executor.reconcile(transport)
    if (boundary === 'result-ack') {
      expect(deliver).toHaveBeenCalledWith(expect.objectContaining(outcome()))
      await executor.acknowledge({ type: 'mcp:result-ack', sessionId: 'new-session', requestId: 'task', taskOwner: 'owner', executorId, accepted: true }, 'owner')
      await executor.reconcile(transport)
    }
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'mcp:receipt', state: 'acknowledged', sessionId: 'new-session' }))
    const ack = { type: 'mcp:receipt-ack' as const, sessionId: 'new-session', requestId: 'task', taskOwner: 'owner', executorId }
    await executor.release(ack, 'other')
    expect((await fs.readdir(directory)).filter(name => /^[a-f0-9]{64}\.json$/.test(name))).toHaveLength(1)
    if (boundary === 'cleanup-failure') {
      const unlink = vi.spyOn(fs, 'unlink').mockRejectedValueOnce(new Error('disk unavailable'))
      await expect(executor.release(ack, 'owner')).rejects.toThrow('disk unavailable')
      unlink.mockRestore()
      executor = new McpTaskExecutor(new McpExecutorJournal(directory))
      await executor.reconcile(transport)
      expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ state: 'acknowledged' }))
    }
    await executor.release(ack, 'owner')
    await executor.release(ack, 'owner')
    expect((await fs.readdir(directory)).filter(name => /^[a-f0-9]{64}\.json$/.test(name))).toHaveLength(0)
    send.mockClear()
    await new McpTaskExecutor(new McpExecutorJournal(directory)).reconcile(transport)
    expect(send).not.toHaveBeenCalled()
  },
)

it.each(Array.from({ length: 12 }, (_, seed) => seed + 1))(
  'executes once through shuffled offers, cancellation, disconnect and result replay (seed %i)', async seed => {
    const executor = new McpTaskExecutor(journal)
    const executorId = await executor.id()
    const offer = { type: 'mcp:call' as const, requestId: 'task', taskOwner: 'owner', executorId, toolName: 'Bash', input: {} }
    let current = true
    const finished = deferred(), started = deferred()
    const cancel = vi.fn()
    const deliver = vi.fn(async (value: McpOutcome) => value)
    const execute = vi.fn(async () => {
      executor.attachCancellation('owner', 'task', cancel)
      started.resolve()
      await finished.promise
      await executor.complete({ ...outcome(), taskOwner: 'owner', executorId })
    })
    const transport = { owner: 'owner', sessionId: 's', current: () => current, send: vi.fn(), execute, deliver }
    const first = executor.offer(offer, transport)
    await started.promise
    const events = ['offer', 'cancel', 'disconnect', 'reconnect', 'offer', 'offer']
    let random = seed
    for (let i = events.length - 1; i > 0; i--) {
      random = (random * 16807) % 2147483647
      const j = random % (i + 1)
      ;[events[i], events[j]] = [events[j]!, events[i]!]
    }
    for (const event of events) {
      if (event === 'cancel') executor.cancel('owner', 'task')
      else if (event === 'disconnect') current = false
      else if (event === 'reconnect') current = true
      else await executor.offer(offer, transport)
    }
    finished.resolve()
    await first
    current = true
    // Server restart/ACK loss replays the immutable result to the new session.
    const restarted = new McpTaskExecutor(new McpExecutorJournal(directory))
    await restarted.offer(offer, { ...transport, sessionId: 'replacement' })
    expect(execute).toHaveBeenCalledOnce()
    expect(deliver).toHaveBeenLastCalledWith(expect.objectContaining(outcome()))
    await restarted.acknowledge({ type: 'mcp:result-ack', sessionId: 'replacement', requestId: 'task', taskOwner: 'owner', executorId, accepted: true }, 'other')
    await restarted.offer(offer, transport)
    const count = deliver.mock.calls.length
    await restarted.acknowledge({ type: 'mcp:result-ack', sessionId: 'replacement', requestId: 'task', taskOwner: 'owner', executorId, accepted: true }, 'owner')
    await new McpTaskExecutor(new McpExecutorJournal(directory)).offer(offer, transport)
    expect(deliver).toHaveBeenCalledTimes(count)
    expect(execute).toHaveBeenCalledOnce()
  },
)

it('reports a run lost when the process that claimed it was killed, and runs it again only when re-offered (INC-2026-0186)', async () => {
  const fixture = path.join(directory, 'journal-kill.mjs')
  await build({ entryPoints: [fileURLToPath(new URL('../../../../packages/client/node.ts', import.meta.url))], bundle: true, platform: 'node', format: 'esm', outfile: fixture })
  const source = `
    import { McpExecutorJournal } from ${JSON.stringify(pathToFileURL(fixture).href)};
    const journal = new McpExecutorJournal(${JSON.stringify(directory)});
    const claim = await journal.claim('owner', 'sleeping');
    process.send(claim.state);
    setInterval(() => {}, 1000);
  `
  const script = path.join(directory, 'claim-and-hang.mjs')
  await fs.writeFile(script, source)
  // The app instance that runs the call: it claims, then is killed mid-run.
  const app = spawn(process.execPath, [script], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] })
  expect(await new Promise((resolve) => app.once('message', resolve))).toBe('new')
  const exited = new Promise((resolve) => app.once('exit', resolve))
  app.kill('SIGKILL')
  await exited
  // The relaunched app: a fresh journal on the same profile.
  const relaunched = new McpExecutorJournal(directory)
  expect(await relaunched.status('owner', 'sleeping')).toEqual({ state: 'lost' })
  // An ordinary offer never runs it a second time.
  expect(await relaunched.claim('owner', 'sleeping')).toEqual({ state: 'lost' })
  // The server re-offers a call that only reads: it runs here, once.
  expect(await relaunched.claim('owner', 'sleeping', true)).toEqual({ state: 'new' })
  expect(await relaunched.status('owner', 'sleeping')).toEqual({ state: 'running' })
})

it('keeps a run claimed by a live process indeterminate, not lost', async () => {
  // This process claimed it and still lives, but another journal instance does not run it.
  expect(await journal.claim('owner', 'elsewhere')).toEqual({ state: 'new' })
  expect(await new McpExecutorJournal(directory).status('owner', 'elsewhere')).toEqual({ state: 'indeterminate' })
})
