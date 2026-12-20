import { expect, it } from 'vitest'
import { loadNodePty, ownPty, ptyEnded } from './pty-lifetime'

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

// A member of the session's group that ignores SIGHUP survives node-pty's own
// kill and the leader's exit. The owner ends the group with the session.
it.runIf(process.platform === 'linux').each(['exit', 'kill'])(
  'ends what the PTY session left in its process group on %s',
  async (mode) => {
    const nodePty = await loadNodePty()
    const script = `(trap '' HUP; exec sleep 30) & echo "ready $!"; ${mode === 'exit' ? 'exit 0' : 'wait'}`
    const pty = ownPty(nodePty.spawn('/bin/sh', ['-c', script], { cols: 80, rows: 24 }))
    let output = ''
    const ready = new Promise<number>((resolve) =>
      pty.onData((chunk) => {
        output += chunk
        const match = /ready (\d+)\D/.exec(output)
        if (match) resolve(Number(match[1]))
      }),
    )
    const child = await ready
    if (mode === 'kill') pty.kill()
    await ptyEnded(pty)
    expect(alive(child)).toBe(false)
  },
)
