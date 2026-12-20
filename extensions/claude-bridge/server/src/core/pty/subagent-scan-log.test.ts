// The subagent scan runs on every transcript change of every watcher; its
// log says only when a directory's state changes (missing, appeared, the
// number of child journals), once for all the watchers of that directory.
import { expect, it, vi } from 'vitest'
import { logSubagentScan } from './subagent-scan-log'

it('logs a directory state once until it changes, across watchers', () => {
  const log = vi.fn()
  for (let scan = 0; scan < 5; scan++) logSubagentScan('/a/subagents', 'scan: no dir /a/subagents', log)
  logSubagentScan('/a/subagents', 'scan: 2 files in /a/subagents', log)
  logSubagentScan('/a/subagents', 'scan: 2 files in /a/subagents', log)
  logSubagentScan('/b/subagents', 'scan: no dir /b/subagents', log)
  logSubagentScan('/a/subagents', 'scan: no dir /a/subagents', log)
  expect(log.mock.calls.map(([line]) => line)).toEqual([
    '[subagent] scan: no dir /a/subagents',
    '[subagent] scan: 2 files in /a/subagents',
    '[subagent] scan: no dir /b/subagents',
    '[subagent] scan: no dir /a/subagents',
  ])
})

it('keeps a bounded memory of directories', () => {
  const log = vi.fn()
  for (let i = 0; i < 5000; i++) logSubagentScan(`/d${i}`, 'scan: no dir', log)
  logSubagentScan('/d4999', 'scan: no dir', log)
  expect(log).toHaveBeenCalledTimes(5000)
})
