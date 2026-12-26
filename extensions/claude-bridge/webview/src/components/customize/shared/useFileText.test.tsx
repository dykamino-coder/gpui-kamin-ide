// @vitest-environment jsdom
// A skill or agent file that cannot be read is told apart from an empty one.
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentBody } from '../agents/AgentBody'

const api = vi.hoisted(() => ({ readSkill: vi.fn() }))
vi.mock('../../../hooks/useBridge', () => ({ useBridge: () => api }))
vi.mock('../skills/SkillContent', () => ({ SkillContent: ({ content }: { content: string }) => <pre>{content}</pre> }))
const root = document.createElement('div')
const settle = async () => { for (let i = 0; i < 3; i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) }) }
const open = async (path: string) => {
  act(() => { render(<AgentBody path={path} />, root) })
  await settle()
}
afterEach(() => { act(() => render(null, root)); api.readSkill.mockReset() })

it('says why a file could not be read, and reads it again', async () => {
  api.readSkill.mockRejectedValueOnce(new Error('access denied')).mockResolvedValueOnce('---\nname: a\n---\nDo it')
  await open('/a.md')
  expect(root.querySelector('[role=alert]')?.textContent).toContain('Could not load: access denied')
  act(() => { root.querySelector('button')!.click() })
  await settle()
  expect(root.querySelector('[role=alert]')).toBeNull()
  expect(root.querySelector('pre')?.textContent).toBe('Do it')
})

it('tells a file that is gone from one with nothing in it', async () => {
  api.readSkill.mockResolvedValueOnce(null).mockResolvedValueOnce('---\nname: b\n---\n')
  await open('/gone.md')
  expect(root.textContent).toContain('the file is no longer there')
  await open('/empty.md')
  expect(root.textContent).toBe('No body content.')
})

it('never shows one file under the name of another', async () => {
  let late = (_: string) => {}
  api.readSkill.mockImplementationOnce(() => new Promise(resolve => { late = resolve }))
    .mockResolvedValueOnce('Second').mockResolvedValueOnce('First')
  await open('/one.md')
  await open('/two.md')
  late('First')
  await settle()
  expect(root.querySelector('pre')?.textContent).toBe('Second')
  await open('/one.md')
  expect(root.querySelector('pre')?.textContent).toBe('First')
})

it('shows the known text at once on a return, and then what the file holds now', async () => {
  const shown = () => root.querySelector('pre')?.textContent
  let answer = (_: string) => {}
  const slow = () => new Promise(resolve => { answer = resolve })
  api.readSkill.mockResolvedValueOnce('Old').mockResolvedValueOnce('Other').mockImplementationOnce(slow)
  await open('/one.md')
  await open('/two.md')
  await open('/one.md')
  expect(shown()).toBe('Old')
  const first = answer
  // Away and back again before the answer: the later read is the newer one.
  api.readSkill.mockResolvedValueOnce('Other').mockResolvedValueOnce('New')
  await open('/two.md')
  await open('/one.md')
  expect(shown()).toBe('New')
  first('Old')
  await settle()
  expect(shown()).toBe('New')
})

it('keeps the known text and says why the file could not be read again', async () => {
  const alert = () => root.querySelector('[role=alert]')?.textContent
  api.readSkill.mockResolvedValueOnce('Old').mockResolvedValueOnce('Other').mockRejectedValueOnce(new Error('access denied'))
  await open('/one.md')
  await open('/two.md')
  await open('/one.md')
  expect(alert()).toContain('access denied')
  expect(root.querySelector('pre')?.textContent).toBe('Old')
  api.readSkill.mockResolvedValueOnce('New')
  act(() => { root.querySelector('button')!.click() })
  await settle()
  expect(alert()).toBeUndefined()
  expect(root.querySelector('pre')?.textContent).toBe('New')
})
