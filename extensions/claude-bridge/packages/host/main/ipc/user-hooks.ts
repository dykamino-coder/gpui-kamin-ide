// The person's own hooks on the page: the list, the editor, and what can be
// done with a hook of Claude Code (turn it off, copy it).
import { ipcMain, type IpcMainInvokeEvent } from '@kaminide/host-compat'
import { changeOwnHooks, copyHook, listUserHooks, setHookEnabled, type HookGroups } from '../hooks/user-hooks'
import { readOwn } from '../own-files'
import { editHook, type HookDraft } from './hook-edit'

export function hookFailure(err: unknown) {
  return { ok: false, error: err instanceof Error ? err.message : String(err) }
}

/** `published`: the server has the change. */
export function registerUserHooksIPC(published: () => Promise<void>): void {
  const change = async (run: () => void) => {
    try {
      run()
      await published()
      return { ok: true }
    } catch (err) {
      return hookFailure(err)
    }
  }

  ipcMain.handle('hooks:list', () => ({
    hooks: (readOwn('settings').hooks ?? {}) as HookGroups,
    others: listUserHooks().filter(({ from }) => from !== 'bridge'),
  }))

  ipcMain.handle('hooks:save', (_e: IpcMainInvokeEvent, draft: HookDraft<Record<string, unknown>>) =>
    change(() => changeOwnHooks((hooks) => editHook(hooks, draft))))

  ipcMain.handle('hooks:delete', (_e: IpcMainInvokeEvent, event: string, matcherIdx: number, handlerIdx: number) =>
    change(() => changeOwnHooks((hooks) => {
      const matchers = hooks[event]
      if (!Number.isInteger(matcherIdx) || !Number.isInteger(handlerIdx) || !matchers?.[matcherIdx]?.hooks[handlerIdx]) {
        throw new Error('Hook not found. Refresh the list before deleting.')
      }
      matchers[matcherIdx]!.hooks.splice(handlerIdx, 1)
      if (matchers[matcherIdx]!.hooks.length === 0) matchers.splice(matcherIdx, 1)
      if (matchers.length === 0) delete hooks[event]
    })))

  ipcMain.handle('hooks:set-enabled', (_e: IpcMainInvokeEvent, id: string, enabled: boolean) => change(() => setHookEnabled(id, enabled)))
  ipcMain.handle('hooks:copy', (_e: IpcMainInvokeEvent, id: string) => change(() => copyHook(id)))
}
