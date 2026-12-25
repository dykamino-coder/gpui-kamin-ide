import { createPlanReader } from '@kamin/bridge-client/chat-view'
import { taskWindow } from './task-window'

/** The plan of the active tab. */
export const activePlan = taskWindow(createPlanReader())
