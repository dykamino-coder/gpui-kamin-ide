// @vitest-environment jsdom
//! The cleanup of an unmounted component does not outlive its test file.
import { expect, it } from 'vitest'
import { h, render } from 'preact'
import { useEffect } from 'preact/hooks'
import { act } from 'preact/test-utils'
import { runLateEffects } from './late-effects'

it('runs the cleanup that a bare unmount leaves for after the paint', async () => {
  let cleaned = 0
  const Row = () => { useEffect(() => () => { cleaned++ }, []); return null }
  const root = document.createElement('div')
  await act(() => { render(h(Row, null), root) })
  render(null, root)
  expect(cleaned).toBe(0)
  await runLateEffects()
  expect(cleaned).toBe(1)
})
