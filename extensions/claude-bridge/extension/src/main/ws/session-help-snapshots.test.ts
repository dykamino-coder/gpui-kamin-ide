import { expect, it, vi } from 'vitest'
import { SessionHelpSnapshots } from '@kamin/bridge-client/host'
import { sessionHelpCard } from '../../../../webview/shared/session-commands'
import { KNOWN_ENGINES } from '../../shared/types'

const claude = KNOWN_ENGINES.find(info => info.id === 'claude')!
const codex = KNOWN_ENGINES.find(info => info.id === 'codex')!
const receipt = (id: string) => ({ id, state: 'read' as const, localResponseKind: 'session-help' as const })

it('resolves each card once and keeps its original engine and user commands on replay', async () => {
  const cards = new SessionHelpSnapshots(sessionHelpCard)
  const read = vi.fn(async () => [{ name: 'first-project-command' }])
  const original = await cards.resolve(receipt('one'), claude, read)
  read.mockResolvedValue([{ name: 'changed-project-command' }])
  expect(await cards.resolve(receipt('one'), codex, read)).toEqual(original)
  expect(original.localResponseTitle).toBe('Claude · Session help')
  expect(original.localResponse).toContain('/first-project-command')
  expect(original.localResponse).not.toContain('/changed-project-command')
  expect(read).toHaveBeenCalledOnce()
  expect((await cards.resolve(receipt('two'), claude, read)).localResponse).toContain('/changed-project-command')
})

it('shares in-flight duplicate resolution and keeps a visible read failure on that card only', async () => {
  const cards = new SessionHelpSnapshots(sessionHelpCard)
  const read = vi.fn().mockRejectedValueOnce(new Error('temporary')).mockResolvedValue([{ name: 'recovered' }])
  const [one, duplicate] = await Promise.all([cards.resolve(receipt('one'), claude, read), cards.resolve(receipt('one'), claude, read)])
  expect(duplicate).toEqual(one)
  expect(one.localResponse).toContain('could not be read')
  expect(read).toHaveBeenCalledOnce()
  expect((await cards.resolve(receipt('two'), claude, read)).localResponse).toContain('/recovered')
})
