import { batch } from '@preact/signals'
import { dropSegmentIndex, forgetCompactSegments } from './all-segments'
import { lastSendAt, tabPromptReady } from './connection'
import { forgetKept } from './kept-refusals'
import { removeTabValue } from './tab-value'
import { clearTabLoad, setPartialHistory } from './tab-load'
import { resetOpenTimeline } from './open-timeline'
import { clearLocalQueue } from './queue'
import { endEngineSwitch } from './engine-switch'
import { pickSettled } from './waiting-pick'
import { cliLinks } from './cli-link'
import { forgetStop } from './unheard-stop'
import { setTabCost, setTabUsage } from './session-usage'
import { pendingPlugins, pickedEffortByTab, tabActivity, tabHibernation, tabWaiting, unconfirmedWork } from './ui'

/** Only a closed tab loses this state. Reconnects and history eviction keep it. */
export function forgetTabSignals(id: string): void {
  batch(() => {
    clearTabLoad(id)
    setPartialHistory(id)
    resetOpenTimeline(id)
    clearLocalQueue(id)
    forgetKept(id)
    endEngineSwitch(id)
    pickSettled(id)
    dropSegmentIndex(id)
    forgetCompactSegments(id)
    setTabUsage(id, null)
    setTabCost(id, null)
    removeTabValue(lastSendAt, id)
    removeTabValue(tabPromptReady, id)
    removeTabValue(pickedEffortByTab, id)
    removeTabValue(tabActivity, id)
    removeTabValue(tabWaiting, id)
    removeTabValue(tabHibernation, id)
    removeTabValue(pendingPlugins, id)
    removeTabValue(unconfirmedWork, id)
    removeTabValue(cliLinks, id)
    forgetStop(id)
  })
}
