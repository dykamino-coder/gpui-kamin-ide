import { expect, it, vi } from 'vitest'
import { primeSettingsCache } from './settings'
import { setEngineEnabled } from '../engine/engine-enablement'

const db = vi.hoisted(() => ({ runAndReadAll: vi.fn(), run: vi.fn() }))
vi.mock('../stats/database/lifecycle', () => ({ getDb: async () => db }))

it('retries SELECT after EIO before editing one engine preference', async () => {
  const fault = Object.assign(new Error('EIO'), { code: 'EIO' })
  db.runAndReadAll
    .mockRejectedValueOnce(fault)
    .mockRejectedValueOnce(fault)
    .mockResolvedValue({
      getRowObjects: () => [{ key: 'engineEnablement', value: '{"claude":false}' }],
    })
  await expect(primeSettingsCache()).rejects.toBe(fault)
  await expect(setEngineEnabled('antigravity', true)).rejects.toBe(fault)
  expect(db.run).not.toHaveBeenCalled()
  await setEngineEnabled('antigravity', true)
  expect(JSON.parse(db.run.mock.calls[0]![1][1])).toEqual({ claude: false, antigravity: true })
})

it('keeps the broken engine setting in DuckDB before replacing it with editable defaults', async () => {
  vi.resetModules()
  db.run.mockClear()
  db.runAndReadAll.mockResolvedValue({ getRowObjects: () => [{ key: 'engineEnablement', value: '{broken' }] })
  const { setEngineEnabled: toggle } = await import('../engine/engine-enablement')
  await toggle('codex', false)
  await toggle('claude', true)
  expect(
    db.run.mock.calls.filter(([, args]) => args.some((v: string) => v.startsWith('engineEnablement.unreadable-'))),
  ).toHaveLength(1)
  expect(JSON.parse(db.run.mock.calls.at(-1)![1][1])).toEqual({ codex: false, claude: true })
})
