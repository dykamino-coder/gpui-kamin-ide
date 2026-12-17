import { afterEach, expect, it, vi } from 'vitest'
import type { BrowserWindow } from '@kaminide/host-compat'
import { clearLogs, getLogs, installConsoleCapture, pushLog } from './error-log'

const sink = (send: (...args: unknown[]) => void) =>
  ({ isDestroyed: () => false, webContents: { send } }) as unknown as BrowserWindow
let release: (() => void) | undefined
afterEach(() => {
  release?.()
  clearLogs()
  vi.restoreAllMocks()
})

it('keeps a bounded ordered snapshot and announces the clear boundary', () => {
  const send = vi.fn()
  release = installConsoleCapture(sink(send))
  for (let i = 0; i <= 500; i++) pushLog('info', 'test', String(i))
  const logs = getLogs()
  expect(logs).toHaveLength(500)
  expect(logs[0]?.message).toBe('1')
  clearLogs()
  expect(send).toHaveBeenLastCalledWith('logs:cleared', logs.at(-1)?.seq)
  expect(getLogs()).toEqual([])
  pushLog('warn', 'test', 'x'.repeat(5000), 'y'.repeat(9000))
  expect(getLogs()[0]?.seq).toBeGreaterThan(logs.at(-1)!.seq!)
  expect(getLogs()[0]?.message).toBe('x'.repeat(4000) + '… (+1000 chars)')
  expect(getLogs()[0]?.stack).toBe('y'.repeat(8000) + '… (+1000 chars)')
})

it('detaches the prior host, prevents recursive warnings and restores the original console', () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const first = vi.fn()
  const off = installConsoleCapture(sink(first))
  const second = vi.fn(() => console.warn('delivery warning'))
  release = installConsoleCapture(sink(second))
  off()
  console.warn('outer')
  expect(first).not.toHaveBeenCalled()
  expect(second).toHaveBeenCalledTimes(1)
  expect(warn).toHaveBeenCalledTimes(2)
  expect(getLogs().map(e => e.message)).toEqual(['outer'])
  release()
  expect(console.warn).toBe(warn)
  expect(getLogs()).toEqual([])
})

it('does not overwrite later console hooks when the host closes', () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  release = installConsoleCapture(sink(vi.fn()))
  const previous = console.warn
  const other = (...args: unknown[]) => previous(...args)
  console.warn = other
  release()
  expect(console.warn).toBe(other)
  console.warn('after close')
  expect(getLogs()).toEqual([])
})
