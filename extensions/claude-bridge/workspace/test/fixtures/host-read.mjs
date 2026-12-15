import { setTimeout as sleep } from 'node:timers/promises'

// Await the IPC result before testing truthiness. A pending Promise is not a
// ready chat. Run only one read at a time and return the exact matching value.
export async function waitForHost(page, timeoutMs, read, arg) {
  let timer
  let expired = false
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      expired = true
      reject(new Error(`Host read timed out after ${timeoutMs} ms: ${read.name || 'workspace state'}`))
    }, timeoutMs)
  })
  async function poll() {
    while (!expired) {
      const value = await page.evaluate(read, arg)
      if (value) return value
      await sleep(50)
    }
  }
  try { return await Promise.race([poll(), deadline]) }
  finally { clearTimeout(timer) }
}

export function firstConversation(page, timeoutMs) {
  return waitForHost(page, timeoutMs, async function conversation() {
    const [tab] = await window.kaminBridge.listTabs()
    return tab?.conversationId && tab
  })
}
