// @vitest-environment jsdom
import { render } from 'preact'
import { afterEach, describe, expect, it } from 'vitest'
import { ConnectorStartStages } from './ConnectorStartStages'

afterEach(() => render(null, document.body))

describe('ConnectorStartStages', () => {
  it('shows where a start stopped and why', () => {
    render(
      <ConnectorStartStages
        stages={[
          { stage: 'spawn', outcome: 'ok', detail: 'pid 42', at: 1 },
          { stage: 'connect', outcome: 'failed', failure: 'missing-module', detail: "Cannot find module 'zod'", at: 2 },
          { stage: 'revision', outcome: 'pending', at: 2 },
        ]}
      />,
      document.body,
    )
    const failed = document.body.querySelector('[data-stage="connect"]')!
    expect(failed.getAttribute('data-outcome')).toBe('failed')
    expect(failed.textContent).toContain("Cannot find module 'zod'")
    expect(document.body.querySelector('[data-stage="revision"]')!.textContent).toContain('not reached')
  })
})