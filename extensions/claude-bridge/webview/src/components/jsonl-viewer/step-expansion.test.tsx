// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { expect, it } from 'vitest'
import { StepExpansion, useStepExpansion } from './step-expansion'
import { turnStepsOpen } from '../../signals/turn-steps'

it('renders only the nested step that changed among 300 open steps', () => {
  const root = document.createElement('div')
  const counts = Array.from({ length: 300 }, () => 0)
  function Step({ n }: { n: number }) {
    const [open, change] = useStepExpansion(String(n))
    counts[n] = counts[n]! + 1
    return <button onClick={() => change(!open)}>{String(open)}</button>
  }
  try {
    act(() => render(<StepExpansion.Provider value="turn">
      {counts.map((_, n) => <Step key={n} n={n} />)}
    </StepExpansion.Provider>, root))
    counts.fill(0)
    const button = root.querySelectorAll('button')[153]!
    act(() => button.click())
    expect(button.textContent).toBe('false')
    expect(counts.reduce((a, b) => a + b)).toBe(1)
    expect(counts[153]).toBe(1)
  } finally {
    act(() => render(null, root))
    turnStepsOpen.value = new Map()
  }
})
