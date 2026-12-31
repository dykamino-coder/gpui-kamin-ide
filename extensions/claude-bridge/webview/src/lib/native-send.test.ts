import { expect, it } from 'vitest'
import type { KaminBridgeApi, TabInfo } from '@kamin/bridge-contracts/types'
import { stampEnter, submitFromPage } from './native-send'

it('stamps only the saved Enter and clears the stamp even on a refused post', () => {
  const message = '1234567890'.repeat(12) + 'done'
  const enter = { kind: 'send', channel: 'pty-submit-text', args: ['tab', message, 'stable-id'] }
  const tab = { connectionAuthority: 'old' } as TabInfo
  const bridge = {
    submitText(...args: unknown[]) {
      const other = { ...enter, args: ['tab', message, 'another'] }
      expect(stampEnter(other)).toBe(other)
      expect(stampEnter({ ...enter, args })).toEqual({ ...enter, nativeAuthority: 'old' })
      throw new Error('full')
    },
  } as unknown as KaminBridgeApi
  expect(() => { submitFromPage(bridge, tab, 'tab', message, 'stable-id') }).toThrow('full')
  expect(stampEnter(enter)).toBe(enter)
})
