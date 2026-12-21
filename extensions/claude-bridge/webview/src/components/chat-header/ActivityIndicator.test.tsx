import { expect, it, vi } from 'vitest'
import { ActivityIndicator } from './ActivityIndicator'

vi.mock('preact/hooks', () => ({
  useEffect: vi.fn(),
  useState: () => [0, vi.fn()],
  useRef: () => ({ current: null }),
}))

it.each(['', '  ', '.', '·', '…', '✳'])('renders no spinner for an empty status %j', (text) => {
  expect(ActivityIndicator({ visible: true, text, thinking: '  ' })).toBeNull()
})

it('shows a thinking preview without a leading separator when the title is empty', () => {
  const row = ActivityIndicator({ visible: true, text: '', thinking: 'Reading a file' })
  expect(JSON.stringify(row)).toContain('Reading a file')
  expect(JSON.stringify(row)).not.toContain('· ')
})

it('keeps a useful activity label and hides a stale one after completion', () => {
  expect(JSON.stringify(ActivityIndicator({ visible: true, text: 'Retrying (2s)' }))).toContain('Retrying (2s)')
  expect(ActivityIndicator({ visible: false, text: 'Retrying (2s)' })).toBeNull()
})
