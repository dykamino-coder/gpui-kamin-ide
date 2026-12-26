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

it('reads a file once, and never shows one file under the name of another', async () => {
  let late = (_: string) => {}
  api.readSkill.mockImplementationOnce(() => new Promise(resolve => { late = resolve })).mockResolvedValueOnce('Second')
  await open('/one.md')
  await open('/two.md')
  late('First')
  await settle()
  expect(root.querySelector('pre')?.textContent).toBe('Second')
  await open('/one.md')
  expect(root.querySelector('pre')?.textContent).toBe('First')
  expect(api.readSkill).toHaveBeenCalledTimes(2)
})
