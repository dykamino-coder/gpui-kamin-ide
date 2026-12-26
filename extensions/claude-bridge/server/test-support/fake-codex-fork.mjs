// thread/fork for fake-codex.mjs: like codex, a new thread with the parent's
// history (what it was told and said) and settings, persisted at once so it
// can be resumed; the parent is left as it was.
import { randomUUID } from 'node:crypto'

export function forkHandlers({ threads, loadThread, saveThread, RpcError }) {
  return {
    'thread/fork': (p) => {
      const parent = threads.get(p?.threadId) ?? loadThread(p?.threadId)
      if (!parent) throw new RpcError(-32600, `no rollout found for thread id ${p?.threadId}`)
      if (parent.active) throw new RpcError(-32600, 'cannot fork a thread while a turn is running')
      // Test option: codex refuses the copy (a missing rollout, a write error).
      if (process.env.FAKE_CODEX_FORK_FAIL) throw new RpcError(-32600, process.env.FAKE_CODEX_FORK_FAIL)
      const fork = { ...structuredClone({ ...parent, live: undefined }), id: randomUUID(), active: null }
      threads.set(fork.id, fork)
      saveThread(fork)
      return { thread: { id: fork.id, model: fork.model, cwd: fork.cwd, path: null }, model: fork.model }
    },
  }
}
