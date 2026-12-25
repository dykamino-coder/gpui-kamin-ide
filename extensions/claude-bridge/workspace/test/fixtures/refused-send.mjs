import path from 'node:path'

// The page's socket to its host, with the host's frames held back on request:
// a page that is busy drawing takes them later, all at once and in order.
/** Call before the page opens. */
export async function heldFrames(page) {
  let held
  let deliver = () => {}
  await page.routeWebSocket(url => url.pathname === '/bridge', socket => {
    const host = socket.connectToServer()
    deliver = message => socket.send(message)
    host.onMessage(message => { held ? held.push(message) : socket.send(message) })
  })
  return {
    hold() { held = [] },
    /** Waits until a held frame contains `text`, then lets the page have them all. */
    async releaseAfter(text) {
      const end = Date.now() + 8000
      while (!held.some(message => String(message).includes(text))) {
        if (Date.now() > end) throw new Error(`The host sent no frame with ${text}`)
        await new Promise(resolve => setTimeout(resolve, 5))
      }
      const frames = held
      held = undefined
      for (const frame of frames) deliver(frame)
    },
  }
}

/** Waits until the refused text is in the input and the chat takes the next
 *  message. On a timeout it says which of the two did not happen. */
export async function waitReturned(page, text) {
  const state = () => page.evaluate(() => {
    const { promptReady, busy, working, queued } = window.bridgeCmd.state()
    return { promptReady, busy, working, queued, input: document.querySelector('#prompt-input')?.value,
      draft: document.querySelector('[data-workspace-draft]')?.getAttribute('data-workspace-draft') }
  })
  try {
    await page.waitForFunction(expected => {
      const { promptReady, busy } = window.bridgeCmd.state()
      return promptReady && !busy && document.querySelector('#prompt-input')?.value === expected
    }, text)
  } catch (error) {
    throw new Error(`The refused message did not come back: ${JSON.stringify(await state())}`, { cause: error })
  }
}

/** Pictures of the draft notice in a narrow and a wide window, for review. */
export async function noticeShots(page, name) {
  const file = process.env.BRIDGE_BROWSER_SCREENSHOT
  if (!file) return
  const before = page.viewportSize()
  for (const [size, width] of [['narrow', 420], ['wide', 1280]]) {
    await page.setViewportSize({ width, height: 720 })
    await page.screenshot({ path: path.join(path.dirname(file), `draft-notice-${name}-${size}.png`) })
  }
  await page.setViewportSize(before)
}
