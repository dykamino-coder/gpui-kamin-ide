// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { SkillDetail } from './SkillDetail'

const container = document.createElement('div')
const bridge = vi.hoisted(() => ({ readSkill: vi.fn(), deleteSkill: vi.fn(), setComponentEnabled: vi.fn(), copyComponent: vi.fn() }))
vi.mock('../../../hooks/useBridge', () => ({ useBridge: () => bridge }))
const onDeleted = vi.fn()
afterEach(() => {
  act(() => render(null, container))
  vi.resetAllMocks()
})

async function select(name: string, canDelete = true) {
  const skill = { name, source: 'user', fileName: name, path: '/' + name, description: '', canDelete }
  await act(async () => { render(<SkillDetail skill={skill} onDeleted={onDeleted} onChanged={onDeleted} />, container) })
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
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('Permission denied')
  expect(onDeleted).not.toHaveBeenCalled()
  await act(async () => { button.click() })
  expect(onDeleted).toHaveBeenCalledOnce()
})

it('turns off or copies a skill of Claude Code instead of deleting it', async () => {
  bridge.readSkill.mockResolvedValue('current')
  bridge.copyComponent.mockRejectedValueOnce(new Error('Disk full')).mockResolvedValueOnce(undefined)
  const onChanged = vi.fn()
  const skill = { name: 'theirs', source: 'user', from: 'claude' as const, fileName: 'theirs', path: '/theirs', description: '', canDelete: false }
  await act(async () => { render(<SkillDetail skill={skill} onDeleted={onDeleted} onChanged={onChanged} />, container) })
  const press = (text: string) => act(async () => {
    Array.from(container.querySelectorAll('button')).find(b => b.textContent!.includes(text))!.click()
  })
  expect(container.textContent).not.toContain('Delete')
  await press('Turn off')
  expect(bridge.setComponentEnabled).toHaveBeenCalledWith('/theirs', false)
  expect(onChanged).toHaveBeenCalledOnce()
  await press('Copy to Bridge')
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('Disk full')
  expect(onDeleted).not.toHaveBeenCalled()
  await press('Copy to Bridge')
  expect(onDeleted).toHaveBeenCalledOnce()
})
