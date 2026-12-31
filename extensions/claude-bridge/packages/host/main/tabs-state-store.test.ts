import { flushStateWrites } from '../state-writer'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const handlers = vi.hoisted(() => new Map<string, (...args: any[]) => any>())
vi.mock('@kaminide/host-compat', () => ({ ipcMain: { handle: (name: string, handler: (...args: any[]) => any) => handlers.set(name, handler) } }))

import { initBridgeState } from './bridge-state'
import { loadTabsState, saveTabsState, type PersistedTab } from './tabs-state-store'
import { registerTabsIPC } from './ipc/tabs'

let root = ''
const tab = (id: string): PersistedTab => ({ id, title: id, cwd: '/work', pinned: false, order: 0 })
const file = () => path.join(root, 'tabs-state.json')

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'tabs-state-'))
  initBridgeState(root)
  handlers.clear()
  registerTabsIPC({ configStore: { get: () => ({ token: 'synthetic-token' }) } as never })
})
afterEach(async () => { await flushStateWrites(); fs.rmSync(root, { recursive: true, force: true }) })

describe('saved tabs', () => {
  it('a save that did not reach disk is reported, and the last saved list stays readable', async () => {
    expect(await handlers.get('tabs:save-state')!({}, [tab('first')])).toEqual({ ok: true })
    const before = fs.readFileSync(file(), 'utf8')
    vi.spyOn(fs.promises, 'rename').mockImplementationOnce(() => { throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' }) })
    const reply = await handlers.get('tabs:save-state')!({}, [tab('second')])
    expect(reply.ok).toBe(false)
    expect(reply.error).toMatch(/ENOSPC/)
    expect(fs.readFileSync(file(), 'utf8')).toBe(before)
    expect(fs.readdirSync(root).filter(name => name.includes('.tmp'))).toEqual([])
    expect(loadTabsState('synthetic-token')!.map(item => item.id)).toEqual(['first'])
  })

  it.each(['EBUSY', 'EACCES', 'EIO'])('rejects %s without losing another list and retries cleanly', async code => {
    const first = [{ ...tab('first'), pinned: true }, { ...tab('other'), order: 1 }]
    await saveTabsState(first, 'a')
    await saveTabsState([tab('before')], 'synthetic-token')
    const before = fs.readFileSync(file())
    vi.spyOn(fs.promises, 'readFile').mockRejectedValueOnce(Object.assign(new Error(code), { code }))
    const failed = await handlers.get('tabs:save-state')!({}, [tab('after')])
    expect(failed).toMatchObject({ ok: false, error: expect.stringContaining(code) })
    expect(fs.readFileSync(file())).toEqual(before)
    expect(loadTabsState('a')).toEqual(first)
    await saveTabsState([tab('after')], 'synthetic-token')
    expect(loadTabsState('a')).toEqual(first)
    expect(loadTabsState('synthetic-token')).toEqual([tab('after')])
  })

  it.each(['{ bad', '{"version":1,"tokenHash":"a","tabs":[],"others":[null]}'])('keeps damaged lists before a new save', async raw => {
    fs.writeFileSync(file(), raw)
    await saveTabsState([tab('next')], 'a')
    const kept = fs.readdirSync(root).filter(name => name.includes('.unreadable-'))
    expect(kept).toHaveLength(1)
    expect(fs.readFileSync(path.join(root, kept[0]!), 'utf8')).toBe(raw)
    expect(loadTabsState('a')).toEqual([tab('next')])
  })

  it('an unreadable file is not taken for an empty list: it is kept aside and the restore fails visibly', async () => {
    await saveTabsState([tab('first')], 'synthetic-token')
    fs.writeFileSync(file(), '{ broken')
    await expect(async () => handlers.get('tabs:restore-state')!({})).rejects.toThrow(/could not be read/)
    await flushStateWrites()
    const kept = fs.readdirSync(root).filter(name => name.startsWith('tabs-state.json.unreadable-'))
    expect(kept).toHaveLength(1)
    expect(fs.readFileSync(path.join(root, kept[0]), 'utf8')).toBe('{ broken')
  })

  it('a file of another token or none at all restores nothing', async () => {
    expect(loadTabsState('synthetic-token')).toBeNull()
    await saveTabsState([tab('first')], 'other-token')
    expect(loadTabsState('synthetic-token')).toBeNull()
  })

  it('keeps the list of a token while another one is in use', async () => {
    await saveTabsState([tab('first')], 'synthetic-token')
    await saveTabsState([tab('second')], 'other-token')
    await saveTabsState([tab('third')], 'other-token')
    expect(loadTabsState('synthetic-token')).toEqual([tab('first')])
    expect(loadTabsState('other-token')).toEqual([tab('third')])
    for (let i = 0; i < 20; i++) await saveTabsState([], `passing-${i}`)
    expect(loadTabsState('synthetic-token')).toBeNull()
    expect(JSON.parse(fs.readFileSync(file(), 'utf8')).others).toHaveLength(8)
  })
})
