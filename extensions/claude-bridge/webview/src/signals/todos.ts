import { createTodoReader } from '@kamin/bridge-client/chat-view'
import { taskWindow } from './task-window'

/** The todo list of the active tab. */
export const activeTodos = taskWindow(createTodoReader())
