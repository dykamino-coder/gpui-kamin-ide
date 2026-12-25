// Reviewed behavior mapping; registration alone never earns execution evidence.
import { fixtureEvidence } from './fixture-evidence.mjs'

export const monitorCases = Object.freeze({
  failure: { ids: ['api:onMonitorError', 'event:monitor:error', 'forward:packages/host/main/plugins/monitors/page.ts#channel'],
    assertion: 'Both pages receive one rejected declaration per tab through the shared monitor broadcaster while valid processes start' },
  list: { ids: ['api:listMonitors', 'invoke:monitors:list'],
    assertion: 'Both browser pages list independently traced project-owned processes and their exact plugin metadata' },
  log: { ids: ['api:getMonitorLog', 'invoke:monitors:get-log'],
    assertion: 'Reattached browsers recover stdout/stderr and unterminated exit tails produced with zero pages; unknown IDs return no log' },
  output: { ids: ['api:onMonitorOutput', 'event:monitor:output'],
    assertion: 'Both browser pages receive exact stream/text/timestamp output and unsubscribing stops further delivery' },
  started: { ids: ['api:onMonitorStarted', 'event:monitor:started'],
    assertion: 'Both browser pages receive one exact started payload per independently owned project monitor' },
  status: { ids: ['api:onMonitorStatus', 'event:monitor:status'],
    assertion: 'Both browser pages receive the nonzero natural exit status while another project process remains alive' },
  stopped: { ids: ['api:onMonitorStopped', 'event:monitor:stopped'],
    assertion: 'Both browser pages observe tab-owned removal; closing a live tab and zero-page host shutdown terminate their traced processes' },
})
for (const value of Object.values(monitorCases)) { Object.freeze(value.ids); Object.freeze(value) }

export function monitorEvidence() { return fixtureEvidence('monitors', monitorCases) }
