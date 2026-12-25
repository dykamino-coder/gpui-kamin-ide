// app-server requests of the chat commands codex's TUI runs (review/start,
// mcpServerStatus/list, skills/list, account/usage/read), for fake-codex.mjs.
// Each request's params go to $CODEX_HOME/fake-state/rpc.jsonl, so tests check
// what the protocol carried.
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

/** Handlers keyed by method, over the fake app-server's own threads and notifier. */
export function commandHandlers({ threads, notify, item, saveThread, RpcError, stateDir }) {
  const record = (method, params) =>
    fs.appendFileSync(path.join(stateDir, 'rpc.jsonl'), JSON.stringify({ method, params }) + '\n')
  return {
    // A review runs inline as one turn of the thread: entered/exited review items.
    'review/start': (p) => {
      record('review/start', p)
      const t = threads.get(p?.threadId)
      if (!t) throw new RpcError(-32600, 'thread not loaded')
      if (t.active) throw new RpcError(-32600, 'turn already running')
      t.turns++
      const turnId = randomUUID()
      t.active = { id: turnId, interrupted: false, effort: null, model: t.model }
      saveThread(t)
      const subject = p.target?.type === 'custom' ? p.target.instructions : p.target?.type
      queueMicrotask(() => {
        notify('turn/started', { threadId: t.id, turn: { id: turnId, status: 'inProgress', error: null, items: [] } })
        item(t, turnId, { type: 'enteredReviewMode', id: `review-in-${turnId}`, review: subject })
        item(t, turnId, {
          type: 'exitedReviewMode',
          id: `review-out-${turnId}`,
          review: `review of ${subject}: no issues`,
        })
        t.active = null
        saveThread(t)
        notify('turn/completed', {
          threadId: t.id,
          turn: { id: turnId, status: 'completed', error: null, items: [], durationMs: 1 },
        })
      })
      return { turn: { id: turnId, status: 'inProgress', error: null, items: [] }, reviewThreadId: t.id }
    },
    'mcpServerStatus/list': (p) => {
      record('mcpServerStatus/list', p)
      const t = threads.get(p?.threadId)
      const bridge = { name: 'bridge', runtimeStatus: t?.mcp ? 'connected' : null, authStatus: 'unsupported' }
      return {
        data: [
          { ...bridge, tools: { Read: {}, Write: {} }, toolsError: null },
          { name: 'broken', runtimeStatus: 'failed', authStatus: 'unsupported', tools: {}, toolsError: 'spawn ENOENT' },
        ],
        nextCursor: null,
      }
    },
    'skills/list': (p) => {
      record('skills/list', p)
      const cwd = p?.cwds?.[0] ?? ''
      return {
        data: [
          {
            cwd,
            skills: [
              {
                name: 'lint',
                description: 'Lint the project',
                path: `${cwd}/.codex/skills/lint`,
                scope: 'repo',
                enabled: true,
              },
              { name: 'old', description: 'Retired', path: `${cwd}/.codex/skills/old`, scope: 'repo', enabled: false },
            ],
            errors: [{ path: `${cwd}/.codex/skills/bad/SKILL.md`, message: 'missing name' }],
          },
        ],
      }
    },
    'account/usage/read': (p) => {
      record('account/usage/read', p)
      const summary = { lifetimeTokens: 1000, peakDailyTokens: null, longestRunningTurnSec: null }
      // Like codex: no estimate for a thread it does not know.
      if (!threads.get(p?.threadId)) return { summary, dailyUsageBuckets: null }
      const threadUsage = {
        threadId: p.threadId,
        estimatedUsageCreditsMicros: 2_500_000,
        estimatedUsageUsdMicros: 125_000,
        groups: [
          {
            model: 'gpt-fake',
            reasoningEffort: 'medium',
            estimatedUsageCreditsMicros: 2_500_000,
            inputTokens: 1200,
            cachedInputTokens: 200,
            outputTokens: 300,
            totalTokens: 1500,
          },
        ],
      }
      return { summary, dailyUsageBuckets: null, threadUsage }
    },
  }
}
