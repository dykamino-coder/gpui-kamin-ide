// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { SkillDetail } from './SkillDetail'
import { answerConfirm, confirmRequest } from '../../../signals/confirm'

const container = document.createElement('div')
const bridge = vi.hoisted(() => ({ readSkill: vi.fn(), deleteSkill: vi.fn() }))
vi.mock('../../../hooks/useBridge', () => ({ useBridge: () => bridge }))
const onDeleted = vi.fn()
afterEach(() => {
  act(() => render(null, container))
  vi.resetAllMocks()
})

async function select(name: string, canDelete = true) {
  const skill = { name, source: 'user', fileName: name, path: '/' + name, description: '', canDelete }
  await act(async () => { render(<SkillDetail skill={skill} onDeleted={onDeleted} />, container) })
}

it('ignores an older read after changing the selected skill', async () => {
  let complete!: (text: string) => void
  bridge.readSkill.mockReturnValueOnce(new Promise(resolve => { complete = resolve })).mockResolvedValueOnce('second body')
  await select('first')
  await select('second')
  await act(async () => { complete('first body') })
  expect(container.textContent).toContain('second body')
  expect(container.textContent).not.toContain('first body')
})

it('respects read-only legacy entries and surfaces a missing file', async () => {
  bridge.readSkill.mockResolvedValue(null)
  await select('legacy', false)
  expect(container.textContent).not.toContain('Delete')
  expect(container.querySelector('[role="alert"]')).toBeTruthy()
})

it('shows failed deletion and lets the user retry', async () => {
  bridge.readSkill.mockResolvedValue('current')
  bridge.deleteSkill.mockRejectedValueOnce(new Error('Permission denied')).mockResolvedValueOnce(undefined)
  await select('current')
  const button = Array.from(container.querySelectorAll('button')).find(b => b.textContent === 'Delete')!
  await act(async () => { button.click() })
  expect(confirmRequest.peek()?.title).toBe('Delete skill?')
  expect(confirmRequest.peek()?.text).toContain('/current')
  expect(confirmRequest.peek()?.text).toContain('Recycle Bin')
  await act(async () => { answerConfirm(false) })
  expect(bridge.deleteSkill).not.toHaveBeenCalled()
  await act(async () => { button.click(); answerConfirm(true) })
  await vi.waitFor(() => expect(container.querySelector('[role="alert"]')?.textContent).toContain('Permission denied'))
  expect(onDeleted).not.toHaveBeenCalled()
  await act(async () => { button.click(); answerConfirm(true) })
  await vi.waitFor(() => expect(onDeleted).toHaveBeenCalledOnce())
})
