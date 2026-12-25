import assert from 'node:assert/strict'
import test from 'node:test'
import { startPreviewServer } from './preview-server.mjs'

for (const stage of ['startup', 'compile', 'success']) {
  test('preview releases both watcher and compiler on ' + stage, async () => {
    const closed = []
    let done
    const compiler = {
      hooks: { done: { tap(_, handler) { done = handler } } },
      close(cb) { closed.push('compiler'); cb() },
    }
    const server = {
      start() {
        if (stage === 'startup') throw new Error(stage)
        done({ hasErrors: () => stage === 'compile', toString: () => stage })
      },
      async stop() { closed.push('watcher') },
    }
    const started = startPreviewServer(server, compiler)
    if (stage === 'success') {
      const close = await started
      assert.deepEqual(closed, [])
      await close()
    } else await assert.rejects(started, { message: stage })
    assert.deepEqual(closed, ['watcher', 'compiler'])
  })
}
