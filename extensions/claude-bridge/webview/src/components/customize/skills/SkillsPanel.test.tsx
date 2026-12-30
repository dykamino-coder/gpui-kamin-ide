// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { SkillsPanel } from './SkillsPanel'
import { answerConfirm } from '../../../signals/confirm'

const container = document.createElement('div')
const bridge = vi.hoisted(() => ({ listSkills: vi.fn(), readSkill: vi.fn(), deleteSkill: vi.fn() }))
vi.mock('../../../hooks/useBridge', () => ({ useBridge: () => bridge }))
vi.mock('../../../lib/panel-cache', () => ({
  readPanelCache: () => [{ name: 'previous-project', source: 'project', path: '/old/file', description: '' }],
  writePanelCache: vi.fn(),
}))
const rows = ['first', 'second'].map(name => ({
  name, source: 'project', path: '/dir/' + name, fileName: name, description: '', canDelete: true,
}))

afterEach(() => {
  act(() => render(null, container))
  vi.resetAllMocks()
})

async function click(text: string) {
  const target = Array.from(container.querySelectorAll<HTMLElement>('div,button')).find(el => el.textContent === text)
  expect(target).toBeTruthy()
  await act(async () => { target!.click() })
}

it('never displays unscoped persisted rows during a cold scan', async () => {
  let complete!: (value: typeof rows) => void
  bridge.listSkills.mockReturnValue(new Promise(resolve => { complete = resolve }))
  await act(async () => { render(<SkillsPanel />, container) })
  expect(container.textContent).not.toContain('previous-project')
  await act(async () => { complete(rows) })
  expect(container.textContent).toContain('/first')
})

it('says why the skills could not be read, also above those read before', async () => {
  bridge.readSkill.mockResolvedValue('Body')
  bridge.listSkills.mockRejectedValueOnce(new Error('The folder is locked'))
  await act(async () => { render(<SkillsPanel />, container) })
  const alert = () => container.querySelector('[role=alert]')?.textContent
  await vi.waitFor(() => expect(alert()).toContain('Could not load: The folder is locked'))
  expect(container.textContent).not.toContain('No skills')

  bridge.listSkills.mockResolvedValueOnce(rows)
  await act(async () => { container.querySelector<HTMLElement>('[role=alert] button')!.click() })
  await vi.waitFor(() => expect(alert()).toBeUndefined())
  await vi.waitFor(() => expect(container.textContent).toContain('/first'))
  await click('/first')
  bridge.deleteSkill.mockResolvedValue(undefined)
  bridge.listSkills.mockRejectedValueOnce(new Error('KBridge did not answer in time'))
  await click('Delete')
  await act(async () => { answerConfirm(true) })
  await vi.waitFor(() => expect(alert()).toContain('Could not load: KBridge did not answer in time'))
  expect(container.textContent, 'what was read stays').toContain('/second')
})

it('refreshes a delayed deletion without closing the next selected skill', async () => {
  let complete!: () => void
  bridge.listSkills.mockResolvedValueOnce(rows).mockResolvedValueOnce(rows.slice(1))
  bridge.readSkill.mockImplementation(async path => 'Body ' + path)
  bridge.deleteSkill.mockReturnValue(new Promise<void>(resolve => { complete = resolve }))
  await act(async () => { render(<SkillsPanel />, container) })
  await vi.waitFor(() => expect(container.textContent).toContain('/first'))
  await click('/first')
  await click('Delete')
  await act(async () => { answerConfirm(true) })
  await click('/second')
  expect(container.textContent).toContain('Body /dir/second')
  await act(async () => { complete() })
  await vi.waitFor(() => expect(container.textContent).not.toContain('/first'))
  expect(container.textContent).toContain('Body /dir/second')
})
