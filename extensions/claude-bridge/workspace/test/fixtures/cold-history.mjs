import assert from 'node:assert/strict'

// The fixture records every frame. Report only synthetic history cursors
// and row keys, so even a socket timeout identifies the missing transition.
export function coldHistory(page, fixture, tabId) {
  const panel = page.locator('.chat-panel').first()
  const row = n => panel.locator('[data-row-key="m-' + n + '"]')
  const requests = () => fixture.receivedFrames()
    .filter(frame => frame.type === 'jsonl:segment-request')
    .map(frame => frame.beforePos)

  async function wait(label, check) {
    try {
      return await check()
    } catch (cause) {
      const state = await panel.evaluate((el, id) => {
        const held = window.__jsonlEntries?.[id] ?? []
        const keys = [...el.querySelectorAll('[data-row-key]')].map(node => node.dataset.rowKey)
        const pages = [...el.querySelectorAll('[data-cursor]')].map(node => ({
          cursor: node.dataset.cursor, loaded: !!node.dataset.loaded, failed: !!node.dataset.failed,
        }))
        return {
          top: el.scrollTop, height: el.scrollHeight, viewport: el.clientHeight,
          first: keys[0], last: keys.at(-1), held: held.length, before: held[0]?._pos, pages,
        }
      }, tabId).catch(() => null)
      throw new Error(`Waiting for ${label}: ${JSON.stringify({ requests: requests(), state })}`, { cause })
    }
  }

  async function request(before, occurrence) {
    const wanted = f => f.type === 'jsonl:segment-request' && f.beforePos === before
    await wait(`history request before ${before} #${occurrence}`, () =>
      fixture.wait(f => wanted(f) && fixture.receivedFrames().filter(wanted).length >= occurrence))
  }

  const bottom = () => wait('live tail at the bottom with the cold page released', () =>
    page.waitForFunction(() => {
      const el = document.querySelector('.chat-panel')
      return el && !el.querySelector('[data-cursor]') && el.querySelector('[data-row-key="m-80"]') &&
        el.scrollHeight > el.clientHeight && el.scrollHeight - el.clientHeight - el.scrollTop <= 1
    }))

  async function wheelUp() {
    await panel.hover()
    await page.mouse.wheel(0, -100000)
  }

  async function visit(occurrence, reply) {
    await bottom()
    await wheelUp()
    // A wheel can reveal held rows and move the anchor down again. Only
    // scroll into the cold range once the oldest resident row is mounted.
    await wait('oldest resident row 40 mounted', () => row(40).waitFor())
    await wheelUp()
    await request(4000, occurrence)
    // Hold at the physical top. Sample every frame as the page grows into
    // the space above row 40, including the initial, clipped portion.
    await panel.evaluate(el => {
      el.scrollTop = 0
      const frames = window.coldPageFrames = []
      function inspect() {
        const page = el.querySelector('[data-cursor="4000"]')
        if (!page) return
        const rows = page.querySelectorAll('[data-row-key]')
        if (rows.length) frames.push({
          first: rows[0].dataset.rowKey, last: rows[rows.length - 1].dataset.rowKey,
          count: rows.length, top: page.getBoundingClientRect().top - el.getBoundingClientRect().top,
          height: page.getBoundingClientRect().height, align: getComputedStyle(page).justifyContent,
        })
        if (rows.length < 40) requestAnimationFrame(inspect)
      }
      requestAnimationFrame(inspect)
    })
    reply(4000, 0)
    // Wait for the whole cold page, including the first row, before leaving it.
    await wait(`cold page #${occurrence} drawn`, () =>
      panel.locator('[data-cursor="4000"][data-loaded] [data-row-key="m-0"]').waitFor())
    await wait('complete frame of row 0 through 39', () =>
      page.waitForFunction(() => window.coldPageFrames.some(f => f.count === 40)))
    const frames = await page.evaluate(() => window.coldPageFrames)
    assert.ok(frames.some(f => f.count < 40), 'expected an incremental paint')
    for (const frame of frames) {
      assert.equal(frame.last, 'm-39', 'wrong neighbour above row 40 in ' + JSON.stringify(frame))
      assert.equal(frame.first, 'm-' + (40 - frame.count), 'noncontiguous page in ' + JSON.stringify(frame))
    }
    await wheelUp()
    await wait('row 0 at the top', () => page.waitForFunction(() => {
      const panel = document.querySelector('.chat-panel')
      const first = panel?.querySelector('[data-row-key="m-0"]')
      return first && panel.scrollTop <= 1 && first.getBoundingClientRect().bottom > panel.getBoundingClientRect().top
    }))
    await page.evaluate(() => window.__scrollChatToBottom())
    await wait('row 0 released', () => row(0).waitFor({ state: 'detached' }))
    await bottom()
  }

  return { request, visit }
}
