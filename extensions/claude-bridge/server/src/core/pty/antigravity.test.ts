import './antigravity-test-env.test-support'
import { describe, expect, it } from 'vitest'

describe('Antigravity quota in the chat limits row', () => {
  // The shape agy 1.5.21 answered live (02.12); the numbers are invented.
  const answer = JSON.stringify({
    command: {
      data: {
        groups: [
          {
            name: 'Gemini Models',
            description: 'Usage for Gemini models.\nModels within this group: Gemini 4 Neon, Gemini 4 Carbon',
            buckets: [
              {
                id: 'gemini-weekly',
                name: 'Weekly Limit Remaining',
                window: 'weekly',
                remaining_fraction: 0.9,
                reset_time: '12/08/2026 07:19:28',
              },
              {
                id: 'gemini-5h',
                name: 'Five Hour Limit Remaining',
                window: '5h',
                remaining_fraction: 0.25,
                reset_time: '12/02/2026 12:00:46',
              },
            ],
          },
          {
            name: 'Claude and GPT models',
            description: 'Models within this group: Claude Opus 5.5, Claude Sonnet 5.5, GPT-OSS 120B',
            buckets: [
              {
                id: '3p-weekly',
                name: 'Weekly Limit Remaining',
                window: 'weekly',
                remaining_fraction: 1,
                reset_time: '01/01/1970 00:00:00',
              },
              {
                id: '3p-5h',
                name: 'Five Hour Limit Remaining',
                window: '5h',
                remaining_fraction: 1,
                reset_time: '01/01/1970 00:00:00',
              },
            ],
          },
        ],
      },
    },
  })

  it("shows the windows of the chat model's group as the 5h and 7d limits", async () => {
    const { agyUsageWindows, parseAgyBuckets } = await import('./antigravity-usage')
    const buckets = parseAgyBuckets(answer)
    // The group is the one whose description names the chat's model family.
    expect(agyUsageWindows(buckets, 'Gemini 4 Carbon')).toEqual([
      { id: 'seven_day', label: 'Gemini Models weekly', percent: 10, resetsAt: '2026-12-08T07:19:28.000Z' },
      { id: 'five_hour', label: 'Gemini Models 5h', percent: 75, resetsAt: '2026-12-02T12:00:46.000Z' },
    ])
    // agy also runs Claude and GPT models: their own buckets; a window not started has no reset.
    expect(agyUsageWindows(buckets, 'claude opus 5.5')).toEqual([
      { id: 'seven_day', label: 'Claude and GPT models weekly', percent: 0, resetsAt: null },
      { id: 'five_hour', label: 'Claude and GPT models 5h', percent: 0, resetsAt: null },
    ])
  })

  it('drops the mode command agy put before a request only when the step names it a command', async () => {
    const { userRequest } = await import('./antigravity-steps')
    const wrap = (text: string, extra = '') => `<USER_REQUEST>\n${text}\n</USER_REQUEST>${extra}`
    const meta = '\n<ADDITIONAL_METADATA>/plan is a [Slash Command]</ADDITIONAL_METADATA>'
    expect(userRequest(wrap('/plan sketch it', meta), ['/plan'])).toBe('sketch it')
    // The user's own words starting the same way stay: the step does not call it a command.
    expect(userRequest(wrap('/plan sketch it'), ['/plan'])).toBe('/plan sketch it')
    // Nothing is a mode command unless the engine names it one.
    expect(userRequest(wrap('/plan sketch it', meta))).toBe('/plan sketch it')
  })

  it('shows no window for a model no group names, never another group’s', async () => {
    const { agyUsageWindows, parseAgyBuckets } = await import('./antigravity-usage')
    const buckets = parseAgyBuckets(answer)
    expect(agyUsageWindows(buckets, 'Gemini 5 Future')).toEqual([])
    expect(agyUsageWindows(buckets, 'gemini-4-carbon-medium')).toEqual([])
    expect(agyUsageWindows(buckets, null)).toEqual([])
  })
})
