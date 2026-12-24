import { batch } from '@preact/signals'
import { dropSegmentIndex, forgetCompactSegments } from './all-segments'
import { lastSendAt, tabPromptReady, tabPromptVisible } from './connection'
import { forgetFileContext } from './file-viewer'
import { forgetKept } from './kept-refusals'
import { removeTabValue } from './tab-value'
import { clearTabLoad } from './tab-load'
import { resetOpenTimeline } from './open-timeline'
import { clearLocalQueue } from './queue'
import { endEngineSwitch } from './engine-switch'
import { cliLinks } from './cli-link'
import { setTabCost, setTabUsage } from './session-usage'
import { pickedEffortByTab, tabActivity, tabHibernation, tabWaiting } from './ui'

/** Only a closed tab loses this state. Reconnects and history eviction keep it. */
export function forgetTabSignals(id: string): void {
  batch(() => {
    clearTabLoad(id)
    resetOpenTimeline(id)
    clearLocalQueue(id)
    forgetKept(id)
    endEngineSwitch(id)
    forgetFileContext(id)
    dropSegmentIndex(id)
    forgetCompactSegments(id)
    setTabUsage(id, null)
    setTabCost(id, null)
    removeTabValue(lastSendAt, id)
    removeTabValue(tabPromptReady, id)
    removeTabValue(tabPromptVisible, id)
    removeTabValue(pickedEffortByTab, id)
    removeTabValue(tabActivity, id)
    removeTabValue(tabWaiting, id)
    removeTabValue(tabHibernation, id)
    removeTabValue(cliLinks, id)
  })
}
