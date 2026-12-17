import { EventEmitter } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
import { grepSearch } from './grep-tool'
import { spawnRipgrep } from './grep-ripgrep'
import { MAX_GREP_BYTES } from '@kamin/bridge-host/main/mcp/tools/fs-shared'

const spawn = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', async (original) => ({ ...await original<typeof import('node:child_process')>(), spawn }))
vi.mock('@kamin/bridge-host/main/mcp/tools/ripgrep-path', () => ({ ripgrepPath: async () => 'rg' }))
vi.mock('@kamin/bridge-host/main/mcp/tools/warm-search', () => ({ warmSearch: () => ({ run: async () => null }) }))
vi.mock('@kamin/bridge-host/main/mcp/tools/local-search/local-grep', () => ({ localGrep: () => null }))

afterEach(() => { spawn.mockReset(); vi.useRealTimers() })

function proc(emit: (child: ReturnType<typeof makeChild>) => void) {
  const child = makeChild()
  spawn.mockImplementation(() => {
    queueMicrotask(() => emit(child))
    return child
  })
  return child
}

function makeChild() {
  const child = Object.assign(new EventEmitter(), {
    stdout: new EventEmitter(), stderr: new EventEmitter(),
    kill: vi.fn((_signal?: string) => { queueMicrotask(() => child.emit('close', null)); return true }),
  })
  return child
}

const search = () => grepSearch({ pattern: 'needle', output_mode: 'content', head_limit: 1 })

it('keeps the diagnostic and matches from one failing search instead of walking twice', async () => {
  proc(child => {
    child.stdout.emit('data', Buffer.from('file.ts:1:needle\n'))
    child.stderr.emit('data', Buffer.from('unreadable directory'))
    child.emit('close', 2)
  })
  const result = await search()
  expect(result.content[0]?.text).toContain('file.ts:1:needle')
  expect(result.content[0]?.text).toContain('unreadable directory')
  expect(spawn).toHaveBeenCalledOnce()
})

it('stops at a complete lookahead record across split UTF-8 and CRLF', async () => {
  const child = proc(child => {
    const bytes = Buffer.from('я.ts:1:needle\r\nsecond\nthird\n')
    child.stdout.emit('data', bytes.subarray(0, 1))
    child.stdout.emit('data', bytes.subarray(1))
  })
  const result = await search()
  expect(result.content[0]?.text).toBe('я.ts:1:needle\n\n[Showing results with pagination = limit: 1]')
  expect(child.kill).toHaveBeenCalledWith('SIGKILL')
})

it('stops counting at the lookahead file, including offset and CRLF', async () => {
  const child = proc(child => {
    child.stdout.emit('data', Buffer.from('first:2\r\nsecond:15\r\nthird:8\r\nlast:12\n'))
    child.emit('close', 0)
  })
  const result = await grepSearch({ pattern: 'needle', output_mode: 'count', offset: 1, head_limit: 1 })
  expect(result.content[0]?.text).toBe('second:15\n\n[Showing results with pagination = limit: 1, offset: 1]')
  expect(child.kill).toHaveBeenCalledWith('SIGKILL')
})

it('bounds a single unterminated record even with a small head limit', async () => {
  proc(child => {
    child.stdout.emit('data', Buffer.alloc(MAX_GREP_BYTES + 1, 120))
    child.emit('close', 0)
  })
  const result = await search()
  expect(result.content[0]?.text?.length).toBeLessThan(200)
  expect(result.content[0]?.text).toContain('Output truncated')
})

it('caps diagnostics by bytes, not the number of pipe chunks', async () => {
  proc(child => {
    child.stderr.emit('data',Buffer.alloc(128*1024,97))
    child.emit('close',2)
  })
  const {stderr}=await spawnRipgrep([],1000)
  expect(stderr.length).toBeLessThan(66*1024)
  expect(stderr).toContain('Additional diagnostics omitted')
})

it('preserves split UTF-8 diagnostics after many short writes',async()=>{
  const message='☀'.repeat(50)
  proc(child=>{
    for(const byte of Buffer.from(message)) child.stderr.emit('data',Buffer.from([byte]))
    child.emit('close',2)
  })
  expect((await spawnRipgrep([],1000)).stderr).toBe(message)
})

it('ends a silent process on the deadline and reports a timeout', async () => {
  vi.useFakeTimers()
  const child = proc(() => {})
  const result = spawnRipgrep(['--files'], 20)
  await vi.advanceTimersByTimeAsync(25)
  expect(child.kill).toHaveBeenCalledWith('SIGKILL')
  expect((await result).timedOut).toBe(true)
  expect(vi.getTimerCount()).toBe(0)
})
