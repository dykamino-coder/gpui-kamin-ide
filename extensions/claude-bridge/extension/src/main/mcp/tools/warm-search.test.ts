import { getEventListeners } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { WarmSearch, findWarmSearch } from './warm-search'

// A stand-in for kamin-search speaking its protocol; the mode is its argument.
const FAKE = String.raw`
const mode = process.argv[2]
let buf = ''
process.stdin.on('data', (d) => {
  buf += d
  let i
  while ((i = buf.indexOf('\n')) !== -1) {
    const req = JSON.parse(buf.slice(0, i))
    buf = buf.slice(i + 1)
    const send = (h, body = '') => process.stdout.write(JSON.stringify({ ...h, stdoutLen: Buffer.byteLength(body) }) + '\n' + body)
    if (mode === 'silent' && (req.cancel || req.args[0] === 'wait')) continue
    if (mode === 'newest') {
      send({ id: req.id, code: 0, newest: req.newest }, 'z\0a\0')
      continue
    }
    if (mode === 'die') process.exit(3)
    if (mode === 'bad') {
      process.stdout.write(req.args[0] + '\n')
      continue
    }
    if (mode === 'fragment') {
      const data = Buffer.from(JSON.stringify({ id: req.id, code: 0, stderr: 'путь', stdoutLen: 3 }) + '\nЯ\0')
      const cut = data.indexOf('путь') + 1
      process.stdout.write(data.subarray(0, cut))
      setTimeout(() => process.stdout.write(data.subarray(cut)), 5)
      continue
    }
    if (mode === 'late') {
      if (req.cancel) continue
      send({ id: req.id, code: 0 }, req.args[0] === 'drop' ? 'x'.repeat(300000) : 'ok')
      continue
    }
    if (req.progress) send({ id: req.id, progress: true })
    if (mode === 'unsupported') send({ id: req.id, unsupported: 'flag' })
    else if (mode === 'hang') { if (req.cancel) send({ id: req.id, code: 1, cancelled: true }) }
    else if (mode === 'cwd') send({ id: req.id, code: 0 }, JSON.stringify([process.cwd(), req.cwd]))
    else if (mode === 'split') {
      const body = 'a.rs\0'.repeat(20000)
      const frame = JSON.stringify({ id: req.id, code: 0, stdoutLen: body.length }) + '\n' + body
      for (let k = 0; k < frame.length; k += 777) process.stdout.write(frame.slice(k, k + 777))
    } else send({ id: req.id, code: 0, stderr: '', truncated: false }, req.args.join(' ') + '\n')
  }
})
`

const dir = mkdtempSync(join(tmpdir(), 'kamin-warm-search-'))
const script = join(dir, 'fake.cjs')
writeFileSync(script, FAKE)
const clients: WarmSearch[] = []
const client = (mode: string): WarmSearch => {
  const c = new WarmSearch(process.execPath, [script, mode])
  clients.push(c)
  return c
}
const opts = { cwd: dir, timeoutMs: 10_000 }

afterEach(() => {
  for (const c of clients.splice(0)) c.dispose()
})
afterAll(() => { rmSync(dir, { recursive: true, force: true }) })

describe('WarmSearch', () => {
  it('accepts newest-first framing only from a worker echoing the requested page', async () => {
    const ranked = await client('newest').run(['-l'], { ...opts, newest: 2 })
    expect(ranked?.newest).toBe(2)
    expect(ranked?.stdout.toString()).toBe('z\0a\0')
    const legacy = await client('echo').run(['-l'], { ...opts, newest: 2 })
    expect(legacy?.newest).toBeUndefined()
  })

  it('routes activity to its request without consuming the final answer or changing legacy requests', async () => {
    const c = client('normal')
    let steps = 0
    const [a, b] = await Promise.all([
      c.run(['aaa'], { ...opts, onProgress: () => steps++ }),
      c.run(['bbb'], opts),
    ])
    expect(steps).toBe(1)
    expect(a?.stdout.toString()).toBe('aaa\n')
    expect(b?.stdout.toString()).toBe('bbb\n')
  })

  it.runIf(process.platform === 'win32')('keeps the worker outside the workspace and forwards each request cwd', async () => {
    const c = client('cwd')
    for (const cwd of [dir, tmpdir()]) {
      const result = await c.run(['--files'], { ...opts, cwd })
      expect(JSON.parse(result?.stdout.toString() ?? 'null')).toEqual([dirname(process.execPath), cwd])
    }
  })

  it('returns the answer with its raw stdout', async () => {
    const c = client('echo')
    const r = await c.run(['--files', '--'], opts)
    expect(r).toEqual({ stdout: Buffer.from('--files --\n'), stderr: '', code: 0, truncated: false, timedOut: false })
    // The process is reused for the next call.
    const pid = c.process?.pid
    expect((await c.run(['x'], opts))?.stdout.toString()).toBe('x\n')
    expect(c.process?.pid).toBe(pid)
  })

  it('settles in-flight calls on disposal and can start a new worker immediately', async () => {
    const c = client('echo')
    for (let i = 0; i < 3; i++) {
      const pending = [c.run(['first'], opts), c.run(['second'], opts)]
      c.dispose()
      expect(await Promise.all(pending)).toEqual([null, null])
    }
    expect((await c.run(['fresh'], opts))?.stdout.toString()).toBe('fresh\n')
  })

  it('cancels in-flight searches at host shutdown without requesting the ripgrep fallback', async () => {
    const c = client('echo')
    const calls = [c.run(['first'], opts), c.run(['second'], opts)]
    const child = c.process
    c.shutdown()
    expect(child?.killed).toBe(true)
    expect(c.process).toBeNull()
    for (const call of calls) await expect(call).rejects.toThrow('Search host closed')
    await expect(c.run(['late'], opts)).rejects.toThrow('Search host closed')
    expect(c.process).toBeNull()
  })

  it('joins a body that arrives in many chunks', async () => {
    const r = await client('split').run(['--files'], opts)
    expect(r?.stdout.length).toBe(5 * 20000)
  })

  it.each(['null', '{"id":1,"stdoutLen":-1}', '{"id":1,"code":0,"stdoutLen":30}', '{"id":1,"code":0}'])(
    'falls back immediately on an invalid worker frame %s',
    async (line) => {
      const c = client('bad')
      expect(await c.run([line], { ...opts, timeoutMs: 1500, maxBytes: 20 })).toBeNull()
      expect(c.process).toBeNull()
    },
  )

  it('keeps split UTF-8 diagnostics separate from the raw NUL-delimited body', async () => {
    const reply = await client('fragment').run(['x'], opts)
    expect(reply?.stderr).toBe('путь')
    expect(reply?.stdout).toEqual(Buffer.from('Я\0'))
  })

  it('drains a cancelled response without losing the next frame', async () => {
    const c = client('late')
    const ac = new AbortController()
    const first = c.run(['drop'], { ...opts, signal: ac.signal })
    const second = c.run(['keep'], opts)
    ac.abort()
    expect((await first)?.code).toBe(1)
    expect((await second)?.stdout.toString()).toBe('ok')
  })

  it('falls back to ripgrep for a command it does not replicate', async () => {
    expect(await client('unsupported').run(['--pcre2'], opts)).toBeNull()
  })

  it('falls back when the process dies, and stays off after three deaths', async () => {
    const c = client('die')
    for (let i = 0; i < 3; i++) {
      expect(c.available).toBe(true)
      expect(await c.run(['x'], opts)).toBeNull()
    }
    expect(c.available).toBe(false)
    expect(await c.run(['x'], opts)).toBeNull()
    expect(c.process).toBeNull()
  })

  it('stops waiting even if the worker ignores cancel, without losing a concurrent reply', async () => {
    const c = client('silent')
    const ac = new AbortController()
    const waiting = c.run(['wait'], { ...opts, signal: ac.signal })
    const other = c.run(['other'], opts)
    ac.abort()
    expect((await waiting)?.code).toBe(1)
    expect((await other)?.stdout.toString()).toBe('other\n')
  }, 2000)

  it('retires an unresponsive worker on deadline and serves the next request', async () => {
    const c = client('silent')
    const expired = await c.run(['wait'], { ...opts, timeoutMs: 50 })
    expect(expired?.timedOut).toBe(true)
    expect(c.process).toBeNull()
    expect((await c.run(['next'], opts))?.stdout.toString()).toBe('next\n')
  }, 2000)

  it('cancels on abort and removes its listener', async () => {
    const c = client('hang')
    const ac = new AbortController()
    const pending = c.run(['x'], { ...opts, signal: ac.signal })
    expect(getEventListeners(ac.signal, 'abort')).toHaveLength(1)
    ac.abort()
    expect((await pending)?.code).toBe(1)
    expect(getEventListeners(ac.signal, 'abort')).toHaveLength(0)
    expect(await c.run(['x'], { ...opts, signal: ac.signal })).toBeNull()
  })
})

describe('findWarmSearch', () => {
  it('is off by KAMIN_SEARCH=0 and off the bundled path outside Windows', () => {
    expect(findWarmSearch({ KAMIN_SEARCH: '0', KAMIN_SEARCH_PATH: script }, process.execPath, 'win32')).toBeNull()
    expect(findWarmSearch({ KAMIN_SEARCH_PATH: script }, process.execPath, 'linux')).toBe(script)
    expect(findWarmSearch({}, join(dir, 'runtime', 'node.exe'), 'linux')).toBeNull()
    writeFileSync(join(dir, 'kamin-search.exe'), '')
    expect(findWarmSearch({}, join(dir, 'runtime', 'node.exe'), 'win32')).toBe(join(dir, 'runtime', '..', 'kamin-search.exe'))
  })
})
