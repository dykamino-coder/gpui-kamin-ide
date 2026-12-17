import { describe, expect, it } from 'vitest'
import { failedToolNotice, noticeText } from '@kamin/bridge-submissions'

describe('failed tool display text', () => {
  it('accepts old activity events without input and does not duplicate a one-line reason', () => {
    expect(failedToolNotice({ toolName: 'Write', status: 'failed', result: 'Disk is read-only' }))
      .toEqual({ title: 'Write', message: 'Disk is read-only' })
  })

  it('retains complete stderr when the host has no textual content', () => {
    const notice = failedToolNotice({ toolName: 'Run', status: 'failed',
      result: { exitCode: 1, stderr: 'First error\nSecond error' } })
    expect(notice.message).toBe('Exit code 1: First error\n\nFirst error\nSecond error')
  })

  it('shows the command and first stderr line without paste wrappers or session identifiers', () => {
    const notice = failedToolNotice({
      toolName: 'PowerShell', status: 'failed',
      input: { command: '<pasted_content id="323a">\n\nGet-Content missing.txt\nWrite-Output done\n</pasted_content>' },
      result: { exitCode: 1, stderr: 'Cannot find path\nsecond diagnostic',
        content: [{ text: 'Exit code 1\nstdout\nCannot find path\nsecond diagnostic' }] },
    })
    expect(notice.title).toBe('PowerShell — Get-Content missing.txt')
    expect(notice.message.split('\n')[0]).toBe('Exit code 1: Cannot find path')
    expect(notice.message).toContain('Write-Output done')
    expect(notice.message).toContain('second diagnostic')
    expect(JSON.stringify(notice)).not.toMatch(/pasted_content|323a/)
  })

  it('supports older hosts with string diagnostics and no stderr metadata', () => {
    const notice = failedToolNotice({ toolName: 'Bash', status: 'failed',
      input: { command: 'false' }, result: 'Exit code 2\nPermission denied\nFull details' })
    expect(notice.title).toBe('Bash — false')
    expect(notice.message).toMatch(/^Exit code 2: Permission denied\n/)
    expect(notice.message).toContain('Full details')
  })

  it('uses a readable denial when there is no command or output', () => {
    expect(failedToolNotice({ toolName: 'Read', input: {}, status: 'denied' }))
      .toEqual({ title: 'Read', message: 'Tool execution denied' })
  })

  it('removes complete, closing, and truncated paste wrappers from visible text', () => {
    expect(noticeText('<pasted_content id="a">hello</pasted_content>')).toBe('hello')
    expect(noticeText('failure <pasted_content id="a"')).toBe('failure')
    const notice = failedToolNotice({ toolName: 'Run', input: { script: '  \r\n echo x\r\n echo y' },
      status: 'failed', result: '<pasted_content id="secret">bad</pasted_content>' })
    expect(notice.title).toBe('Run — echo x')
    expect(notice.message).not.toContain('pasted_content')
  })
})
