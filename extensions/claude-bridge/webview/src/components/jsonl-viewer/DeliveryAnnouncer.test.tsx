// @vitest-environment jsdom
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { DeliveryAnnouncer, UNDELIVERED_STATES } from './DeliveryAnnouncer'
import { activeTabId } from '../../signals/tabs'
import { receiveSubmission, submissions } from '../../signals/submissions'

const root = document.createElement('div')
const said = () => root.querySelector('[data-delivery-announcer]')!.textContent
beforeEach(() => {
  vi.useFakeTimers()
  submissions.value = new Map()
  activeTabId.value = 'tab'
  act(() => render(<DeliveryAnnouncer />, root))
})
afterEach(() => {
  act(() => render(null, root))
  vi.useRealTimers()
})

it('announces a delivery once, and the next one with the same words again', () => {
  expect(root.querySelector('[data-delivery-announcer][aria-live="polite"]')).not.toBeNull()
  act(() => receiveSubmission('tab', { id: 'a', text: 'first', state: 'queued' }))
  expect(said()).toBe('')
  act(() => receiveSubmission('tab', { id: 'a', state: 'sending' }))
  expect(said()).toBe('')
  act(() => receiveSubmission('tab', { id: 'a', state: 'read' }))
  expect(said()).toBe('Message delivered to the CLI.')
  act(() => {
    vi.advanceTimersByTime(2000)
  })
  expect(said()).toBe('')
  act(() => receiveSubmission('tab', { id: 'a', state: 'read' }))
  expect(said()).toBe('')
  act(() => receiveSubmission('tab', { id: 'b', text: 'second', state: 'queued' }))
  act(() => receiveSubmission('tab', { id: 'b', state: 'read' }))
  expect(said()).toBe('Message delivered to the CLI.')
})

it('says nothing for a message that was cancelled, already read in history, or read in another chat', () => {
  act(() => receiveSubmission('tab', { id: 'old', text: 'history', state: 'read' }))
  act(() => receiveSubmission('tab', { id: 'gone', text: 'cancelled', state: 'queued' }))
  act(() => receiveSubmission('tab', { id: 'gone', state: 'cancelled' }))
  act(() => receiveSubmission('other', { id: 'x', text: 'elsewhere', state: 'queued' }))
  act(() => receiveSubmission('other', { id: 'x', state: 'read' }))
  expect(said()).toBe('')
})

it('dims exactly the states in which the CLI does not have the message, at a readable contrast', () => {
  const css = fs.readFileSync(path.join(__dirname, 'SubmissionBadge.module.css'), 'utf8')
  const rule = /:has\(([^)]*)\)\s*:global\(\.entry-text\)\s*\{\s*opacity:\s*([\d.]+)/.exec(css)!
  const dimmed = [...rule[1].matchAll(/data-state='([a-z]+)'/g)].map((match) => match[1])
  expect(dimmed.sort()).toEqual([...UNDELIVERED_STATES].sort())
  // Blend of the text over the card, as sRGB; contrast per WCAG 2.1.
  const opacity = Number(rule[2])
  const luminance = (rgb: number[]) =>
    rgb
      .map((v) => v / 255)
      .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
      .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0)
  const contrast = (text: number[], card: number[]) => {
    const blended = text.map((v, i) => opacity * v + (1 - opacity) * card[i])
    const [light, dark] = [luminance(blended), luminance(card)].sort((a, b) => b - a)
    return (light + 0.05) / (dark + 0.05)
  }
  expect(contrast([0xcf, 0xd4, 0xe2], [0x3d, 0x3f, 0x51])).toBeGreaterThanOrEqual(4.5)
  expect(contrast([0x16, 0x16, 0x13], [0xf6, 0xef, 0xeb])).toBeGreaterThanOrEqual(4.5)
})
