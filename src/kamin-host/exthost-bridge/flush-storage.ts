import { drainWrites } from "../confirm-writes.js"
import { JsonStore } from "../json-store.js"
import { flushWebviewStates } from "../services/storage.js"

/** Works even during activation, before the webview RPC table is ready. */
export function flushChildStorage(closing = false, final = false): Promise<boolean> {
  return drainWrites(() => [flushWebviewStates(closing), JsonStore.flushAll(closing)], closing, final)
}
