import { confirmWrites } from "../confirm-writes.js"
import { JsonStore } from "../json-store.js"
import { pendingSettingsWrites } from "../services/config.js"
import { flushWebviewStates } from "../services/storage.js"

/** Works even during activation, before the webview RPC table is ready. */
export function flushChildStorage(closing = false): Promise<boolean> {
  return confirmWrites([flushWebviewStates(closing), JsonStore.flushAll(closing), pendingSettingsWrites(closing)], closing)
}
