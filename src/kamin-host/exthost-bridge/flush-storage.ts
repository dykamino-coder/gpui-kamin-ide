import { drainWrites } from "../confirm-writes.js"
import { JsonStore } from "../json-store.js"

/** Includes settings writes and secret relays started before shutdown. */
export function flushChildStorage(closing = false, final = false): Promise<boolean> {
  return drainWrites(() => [JsonStore.flushAll(closing)], closing, final)
}
