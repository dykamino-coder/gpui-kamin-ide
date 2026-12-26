import './linux-browser-only.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { CHATS, openChats, watchFrames } from './long-chats.mjs'

/** The row at the top of the view, and where it stands. */
const readPlace = () => {
  const host = document.querySelector('.chat-panel'), { top } = host.getBoundingClientRect()
  const row = [...host.querySelectorAll('[data-row-key]')].find(row => row.getBoundingClientRect().bottom > top + 1)
  window.__mark = row.dataset.rowKey
  return { at: Math.round(row.getBoundingClientRect().top), fromEnd: Math.round(host.scrollHeight - host.scrollTop - host.clientHeight) }
}

/** Goes up a chat by steps; after each one the reader leaves the chat and comes
 *  back. Every frame of the return shows the row he was at where it was. */
async function comesBack(t, answer, step, steps) {
  const { page } = await openChats(t, { answer }, watchFrames)
  // The rows take their heights over more frames, as on a busy machine.
  const devtools = await page.context().newCDPSession(page)
  await devtools.send('Emulation.setCPUThrottlingRate', { rate: 4 })
  const open = id => page.evaluate(id => { window.__frames.splice(0); void window.bridgeCmd.switchTab(id) }, id)
  const wrong = [], from = []
  for (const chat of CHATS.slice(1, 3)) {
    await open(chat)
    await page.waitForTimeout(1500)
    for (let i = 0; i < steps; i++) {
      await page.locator('.chat-panel').hover()
      await page.mouse.wheel(0, -step)
      await page.waitForTimeout(700)
      const place = await page.evaluate(readPlace)
      from.push(place.fromEnd)
      await open(CHATS[0])
      await page.waitForTimeout(500)
      await open(chat)
      await page.waitForFunction(chat => window.__frames.some(frame => frame.chat === chat), chat)
      await page.waitForTimeout(800)
      const frames = (await page.evaluate(() => window.__frames.splice(0))).filter(frame => frame.chat === chat)
      const moved = frames.filter(frame => frame.mark === null || Math.abs(frame.mark - place.at) > 1)
      if (moved.length) wrong.push({ chat, ...place, frames: frames.length, moved: moved.length, first: moved[0].mark, last: frames.at(-1).mark })
    }
  }
  assert.deepEqual(wrong, [])
  assert.ok(Math.max(...from) > 3100, `read as far as ${Math.max(...from)} px from the end`)
}

// From one line to three screens: the top of the view is mostly deep inside a row,
// far past the height the row is guessed to have before it is laid out.
test('a chat left deep inside a tall answer comes back to the same line, in every frame', { timeout: 180_000 }, t =>
  comesBack(t, turn => Array.from({ length: [2, 45, 7, 90, 1, 25][turn % 6] }, (_, i) => `${i + 1}. fact ${i} of answer ${turn}`).join('\n'), 450, 12))

// Many rows above the place, and views that begin between two of them.
test('a chat left among short rows comes back to the same row, in every frame', { timeout: 180_000 }, t =>
  comesBack(t, turn => Array.from({ length: [2, 5, 1, 12, 1, 3][turn % 6] }, (_, i) => `${i + 1}. fact ${i} of answer ${turn}`).join('\n'), 900, 8))
