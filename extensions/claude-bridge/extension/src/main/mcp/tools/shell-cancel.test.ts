import { describe, expect, it, vi } from 'vitest'
import { runForegroundCommand } from '@kamin/bridge-host/main/mcp/tools/shell-foreground'
import { REGISTER_CHILD, treeEnv } from '../../../../../packages/test-support/tree-kill'

// The Windows tree killer is replaced by a double with its contract: its
// speed depends on the host's WMI, not on this code.
vi.mock('node:child_process', async (load) => {
  const real = await load<typeof import('node:child_process')>()
  const { withTreeKillDouble } = await import('../../../../../packages/test-support/tree-kill')
  const spawn = withTreeKillDouble(real)
  return { ...real, default: { ...real, spawn }, spawn }
})
describe('foreground shell task cancellation', () => {
  it('does not spawn a command whose request was already cancelled', async () => {
    const controller = new AbortController()
    controller.abort()
    const result = await runForegroundCommand(
      'throw new Error("must not run")',
      process.execPath,
      10_000,
      ['-e'],
      process.env,
      controller.signal,
    )
    expect(result.content[0]!.text).toContain('cancelled')
  })
  it('terminates its own process tree, including a child ignoring TERM', async () => {
    const controller = new AbortController()
    const code = `const {spawn}=require('node:child_process');const child=spawn(process.execPath,['-e',"process.on('SIGTERM',()=>{});setInterval(()=>{},1000)"],{stdio:'inherit',windowsHide:true});${REGISTER_CHILD}console.log('child='+child.pid);setInterval(()=>{},1000)`
    // Cancel once the child is running (it has printed its pid), not after a
    // fixed delay: on a loaded machine starting two Node processes takes longer.
    let printed = ''
    const result = await runForegroundCommand(code, process.execPath, 60_000, ['-e'], { ...process.env, ...treeEnv() }, controller.signal,
      (chunk) => { printed += chunk; if (/child=\d+/.test(printed)) controller.abort() })
    expect(result.content[0]!.text).toContain('Command cancelled')
    const pid = Number(/child=(\d+)/.exec(result.content[0]!.text)?.[1])
    expect(pid).toBeGreaterThan(0)
    // The root stays until the tree kill has reported, so wait for its result.
    const alive = () => { try { process.kill(pid, 0); return true } catch { return false } }
    for (let i = 0; i < 240 && alive(); i++) await new Promise((resolve) => setTimeout(resolve, 25))
    expect(alive()).toBe(false)
  }, 0) // bounded by the command's own 60 s limit and the 6 s wait above
})
