import { Button } from '../ui/Button'
import { expect, it, vi } from 'vitest'
import { ConnectionErrorNotice } from './ConnectionErrorNotice'

vi.mock('../../hooks/useBridge', () => ({ useBridge: () => ({}) }))

const buttons = (node: any): any[] =>
  ([] as any[]).concat(node?.props?.children ?? []).flatMap((child) =>
    child?.type === Button ? [child] : child?.props ? buttons(child) : [],
  )

it('shows a held refusal with the Retry the client waits for', () => {
  const onRetry = vi.fn()
  const notice = ConnectionErrorNotice({ error: 'Antigravity is not signed in on this Bridge server.', onRetry })
  expect(notice.props.role).toBe('alert')
  expect(notice.props.children).toContain('Antigravity is not signed in on this Bridge server.')
  const [retry] = buttons(notice)
  expect(retry.props.children).toBe('Retry')
  retry.props.onClick()
  expect(onRetry).toHaveBeenCalledOnce()
})

it('names the error alone where another notice owns the choice', () => {
  expect(buttons(ConnectionErrorNotice({ error: 'Session error' }))).toEqual([])
})
