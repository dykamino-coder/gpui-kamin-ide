import './linux-browser-only.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { CHATS, ROWS, openChats, watchFrames } from './long-chats.mjs'

test('no frame of an opening chat shows another place of it, or an empty conversation', { timeout: 90_000 }, async t => {
  const { page, last } = await openChats(t, {}, watchFrames)
  const frames = async (chat, what, seen = last(chat).waitFor()) => {
    await seen
    await page.waitForTimeout(700)
    const drawn = await page.evaluate(() => window.__frames.splice(0))
    assert.ok(drawn.some(frame => frame.chat === chat), `${what}: the chat was drawn`)
    assert.deepEqual(drawn.filter(frame => frame.text.includes('No messages yet')), [], `${what}: an empty conversation`)
    return drawn.filter(frame => frame.chat === chat)
  }
  const atEnd = (drawn, what) => assert.deepEqual(drawn.filter(frame => Math.abs(frame.gap) > 1), [], `${what}: away from the end`)
  const open = id => page.evaluate(id => { window.__frames.splice(0); void window.bridgeCmd.switchTab(id) }, id)

  atEnd(await frames(CHATS[0], 'page load'), 'page load')
  await page.evaluate(id => window.__ended(id), CHATS[2])
  for (const [chat, what] of [[CHATS[1], 'first opening'], [CHATS[2], 'first opening'], [CHATS[1], 'return'], [CHATS[2], 'return']]) {
    await open(chat)
    atEnd(await frames(chat, what), `${what} of ${chat}`)
  }
  // The rows stay on the screen until the ones that replace them are all here.
  for (const wait of [100, 0]) {
    const what = `sent again after ${wait} ms`
    await page.evaluate(([id, wait]) => { window.__frames.splice(0); window.__shown = window.__jsonlEntries[id]; window.__again(id, wait) }, [CHATS[2], wait])
    await page.waitForFunction(id => window.__jsonlEntries[id]?.length && window.__jsonlEntries[id] !== window.__shown, CHATS[2])
    await page.waitForTimeout(700)
    const drawn = await page.evaluate(() => window.__frames.splice(0))
    assert.ok(drawn.length, `${what}: frames were drawn`)
    assert.deepEqual(drawn.filter(frame => frame.last !== `${CHATS[2]}-${ROWS - 1}`), [], `${what}: another end of the chat, or none`)
    atEnd(drawn, what)
  }

  // The reader leaves the chat above its end, and comes back to the same row.
  await page.locator('.chat-panel').hover()
  for (let step = 0; step < 6; step++) { await page.mouse.wheel(0, -300); await page.waitForTimeout(60) }
  await page.waitForTimeout(500)
  const place = await page.evaluate(() => {
    const host = document.querySelector('.chat-panel'), { top } = host.getBoundingClientRect()
    const row = [...host.querySelectorAll('[data-row-key]')].find(row => row.getBoundingClientRect().bottom > top + 1)
    window.__mark = row.dataset.rowKey
    return Math.round(row.getBoundingClientRect().top)
  })
  await open(CHATS[1])
  await frames(CHATS[1], 'another chat')
  await open(CHATS[2])
  const back = await frames(CHATS[2], 'return to the place', page.waitForFunction(() => window.__frames.some(frame => frame.mark !== null)))
  assert.deepEqual(back.filter(frame => frame.mark === null || Math.abs(frame.mark - place) > 1), [], `away from the place at ${place}`)
})

// A row that has a guessed height in one frame and its own in the next moves every row above it.
for (const failed of [false, true]) test(`the rows of an opened chat stand still from its first frame: ${failed ? 'failed turns' : 'answers'}`, { timeout: 90_000 }, async t => {
  const { page, last } = await openChats(t, { failed, answer: failed ? turn => `The limit of turn ${turn} is reached` : undefined }, watchFrames)
  await page.waitForTimeout(700)
  for (const chat of [CHATS[1], CHATS[2], CHATS[1], CHATS[2]]) {
    await page.evaluate(id => { window.__frames.splice(0); void window.bridgeCmd.switchTab(id) }, chat)
    await last(chat).waitFor()
    await page.waitForTimeout(700)
    const drawn = (await page.evaluate(() => window.__frames.splice(0))).filter(frame => frame.chat === chat), end = drawn.at(-1).seen
    assert.ok(Object.keys(end).length > 2, 'several rows are on the screen')
    assert.deepEqual(drawn.flatMap(({ seen }, i) => Object.entries(seen).filter(([key, top]) => key in end && Math.abs(top - end[key]) > 1).map(([key, top]) => `frame ${i}: ${key} by ${end[key] - top}`)), [])
  }
})

// The newest records can be a hundred lines of bookkeeping and one warning of a hook.
test('a chat whose newest records draw one line opens full, and that line stands still', { timeout: 90_000 }, async t => {
  const { page, last } = await openChats(t, { notes: 7, tail: 1, answer: turn => `Short answer ${turn}` }, watchFrames)
  const check = async (chat, what) => {
    await page.waitForTimeout(1500)
    const drawn = (await page.evaluate(() => window.__frames.splice(0))).filter(frame => frame.chat === chat), key = `${chat}-${ROWS - 1}`
    assert.ok(drawn.length, `${what}: the chat was drawn`)
    assert.deepEqual(drawn.filter(frame => frame.empty > 80).map(frame => frame.empty), [], `${what}: an empty screen under the last row`)
    assert.deepEqual(drawn.map(frame => frame.seen[key]).filter((top, i, all) => !(Math.abs(top - all.at(-1)) <= 1)), [], `${what}: the last row moved to ${drawn.at(-1).seen[key]}`)
  }
  await check(CHATS[0], 'page load')
  for (const [chat, what] of [[CHATS[1], 'first opening'], [CHATS[2], 'first opening'], [CHATS[1], 'return']]) {
    await page.evaluate(id => { window.__frames.splice(0); void window.bridgeCmd.switchTab(id) }, chat)
    await last(chat).waitFor()
    await check(chat, `${what} of ${chat}`)
  }
  // A chat that was closed says that its history is complete before the rows are here.
  await page.evaluate(id => { window.__frames.splice(0); void window.bridgeCmd.switchTab(id); window.__ended(id) }, CHATS[3])
  await last(CHATS[3]).waitFor()
  await check(CHATS[3], 'opening of a closed chat')
  // The older rows take longer than a cover may: they come above what is shown by then.
  await page.evaluate(id => { window.__olderAfter = 4500; void window.bridgeCmd.switchTab(id) }, CHATS[4])
  await last(CHATS[4]).waitFor()
  const alone = await page.evaluate(() => window.__frames.at(-1))
  assert.equal(Object.keys(alone.seen).length, 1, 'the newest row does not wait for ever')
  await page.locator(`.chat-panel [data-row-key="${CHATS[4]}-${ROWS - 5}"]`).waitFor()
  await page.waitForTimeout(500)
  const { empty, gap } = await page.evaluate(() => window.__frames.at(-1))
  assert.ok(empty <= 80 && gap <= 1, `late older rows left ${empty} px empty under the last one, ${gap} px to the end`)
})

// The header and the field belong to the next chat at once, the rows a moment later.
test('the rows of the last chat stand still while a chat with a taller field comes', { timeout: 90_000 }, async t => {
  const { page, last } = await openChats(t, {}, watchFrames)
  const open = async id => { await page.evaluate(id => void window.bridgeCmd.switchTab(id), id); await last(id).waitFor(); await page.waitForTimeout(300) }
  const field = page.locator('#prompt-input'), height = () => field.evaluate(el => el.getBoundingClientRect().height)
  // The history of this chat did not come yet: the draft is all there is of it.
  await page.evaluate(id => { window.__replayAfter = 1e6; void window.bridgeCmd.switchTab(id) }, CHATS[1])
  await page.waitForFunction(() => !document.querySelector('.chat-panel [data-row-key]'))
  await field.fill(Array.from({ length: 6 }, (_, i) => `line ${i} of a draft`).join('\n'))
  const tall = await height()
  await open(CHATS[0])
  const low = await height()
  assert.ok(tall > low + 40, `the field of the next chat is taller: ${low} to ${tall}`)
  const before = await page.evaluate(id => { const now = window.__frames.splice(0).at(-1).seen; window.__replayAfter = 300; void window.bridgeCmd.switchTab(id); return now }, CHATS[1])
  await last(CHATS[1]).waitFor()
  const held = (await page.evaluate(() => window.__frames.splice(0))).filter(frame => frame.chat === CHATS[0])
  assert.ok(held.length > 5, 'the last chat is held')
  assert.deepEqual(held.flatMap(({ seen }, i) => Object.entries(seen).filter(([key, top]) => key in before && Math.abs(top - before[key]) > 1).map(([key, top]) => `frame ${i}: ${key} by ${top - before[key]}`)), [])
})

for (const picture of [false, true]) test(`a chat with a long draft opens with it: the rows never stand over an empty field${picture ? ', or a picture without its place' : ''}`, { timeout: 90_000 }, async t => {
  const text = Array.from({ length: 6 }, (_, i) => `line ${i} of a draft`).join('\n')
  const attachments = picture ? [{ path: `/tmp/bridge-upload-${'a'.repeat(64)}/payload/seen.png`, name: 'seen.png', ext: 'png' }] : []
  const { page, last } = await openChats(t, { drafts: { [CHATS[1]]: { text, attachments } } }, watchFrames)
  await page.evaluate(id => { window.__frames.splice(0); window.__chosen(id) }, CHATS[1])
  await last(CHATS[1]).waitFor()
  await page.waitForTimeout(1000)
  assert.equal(await page.locator('#prompt-input').evaluate(el => el.value ?? el.innerText), text)
  assert.equal(await page.locator('.attachment-item .chat-image-thumb').count(), attachments.length)
  const drawn = (await page.evaluate(() => window.__frames.splice(0))).filter(frame => frame.chat === CHATS[1]), end = drawn.at(-1).seen
  assert.deepEqual(drawn.flatMap(({ seen }, i) => Object.entries(seen).filter(([key, top]) => key in end && Math.abs(top - end[key]) > 1).map(([key, top]) => `frame ${i}: ${key} by ${end[key] - top}`)), [])
})

test('a chat whose connection came back keeps its rows, and the reader keeps the place', { timeout: 90_000 }, async t => {
  const { page } = await openChats(t, { browser: true }, watchFrames)
  await page.waitForTimeout(1000)
  const reconnect = async () => {
    await page.evaluate(id => { window.__frames.splice(0); window.__shown = window.__jsonlEntries[id]; window.__reconnected() }, CHATS[0])
    await page.waitForFunction(id => window.__jsonlEntries[id]?.length && window.__jsonlEntries[id] !== window.__shown, CHATS[0])
    await page.waitForTimeout(700)
    return page.evaluate(() => window.__frames.splice(0))
  }
  const atEnd = await reconnect()
  assert.ok(atEnd.length, 'frames were drawn')
  assert.deepEqual(atEnd.filter(frame => frame.last !== `${CHATS[0]}-${ROWS - 1}` || Math.abs(frame.gap) > 1), [], 'another end of the chat, or none')
  await page.locator('.chat-panel').hover()
  for (let step = 0; step < 6; step++) { await page.mouse.wheel(0, -300); await page.waitForTimeout(60) }
  await page.waitForTimeout(500)
  const place = await page.evaluate(() => {
    const host = document.querySelector('.chat-panel'), { top } = host.getBoundingClientRect()
    const row = [...host.querySelectorAll('[data-row-key]')].find(row => row.getBoundingClientRect().bottom > top + 1)
    window.__mark = row.dataset.rowKey
    return Math.round(row.getBoundingClientRect().top)
  })
  const mark = Number((await page.evaluate(() => window.__mark)).split('-').at(-1))
  assert.ok(mark < ROWS - 12, `the reader is above what the host sends again: row ${mark}`)
  const reading = await reconnect()
  assert.deepEqual(reading.filter(frame => frame.mark === null || Math.abs(frame.mark - place) > 1), [], `away from the place at ${place}`)
})

test('a chat that ends with rows that draw nothing is never called empty, and keeps the place', { timeout: 90_000 }, async t => {
  const { page } = await openChats(t, { browser: true, notes: 7 }, watchFrames)
  await page.waitForTimeout(1500)
  const frames = async (what, act, ms) => {
    await page.evaluate(() => { window.__frames.splice(0) })
    await act()
    await page.waitForTimeout(ms)
    const drawn = await page.evaluate(() => window.__frames.splice(0))
    assert.ok(drawn.length, `${what}: frames were drawn`)
    assert.deepEqual(drawn.filter(frame => frame.text.includes('No messages yet')), [], `${what}: an empty conversation`)
    return drawn
  }
  const open = id => page.evaluate(id => { void window.bridgeCmd.switchTab(id) }, id)
  // Its older rows come one page after its end.
  assert.ok((await frames('first opening', () => open(CHATS[1]), 1500)).some(frame => frame.chat === CHATS[1]), 'the chat was drawn')
  await frames('return', () => open(CHATS[0]), 900)
  await page.locator('.chat-panel').hover()
  for (let step = 0; step < 10; step++) { await page.mouse.wheel(0, -300); await page.waitForTimeout(60) }
  await page.waitForTimeout(700)
  const place = await page.evaluate(() => {
    const host = document.querySelector('.chat-panel'), { top } = host.getBoundingClientRect()
    const row = [...host.querySelectorAll('[data-row-key]')].find(row => row.getBoundingClientRect().bottom > top + 1)
    window.__mark = row.dataset.rowKey
    return Math.round(row.getBoundingClientRect().top)
  })
  const away = drawn => drawn.filter(frame => frame.chat === CHATS[0] && (frame.mark === null || Math.abs(frame.mark - place) > 1))
  const kept = await frames('reconnection', () => page.evaluate(() => window.__reconnected()), 1500)
  assert.deepEqual(away(kept), [], `away from the place at ${place}`)
  assert.ok(await page.evaluate(id => window.__jsonlEntries[id].length > 100, CHATS[0]), 'the older rows are held')
  await frames('another chat', () => open(CHATS[1]), 900)
  const back = await frames('return after a reconnection', () => open(CHATS[0]), 1500)
  assert.ok(back.some(frame => frame.chat === CHATS[0]), 'the chat was drawn')
  assert.deepEqual(away(back), [], `away from the place at ${place}`)
})

test('every chat opens at its end, and the ones left behind let their history go', { timeout: 90_000 }, async t => {
  const { page, last } = await openChats(t)
  const gaps = {}
  for (const id of CHATS.slice(1)) {
    await page.evaluate(id => { void window.bridgeCmd.switchTab(id) }, id)
    await last(id).waitFor()
    // The rows take their real heights in the first frames; nothing moves later.
    await page.waitForTimeout(700)
    gaps[id] = await page.locator('.chat-panel').evaluate(host => Math.round(host.scrollHeight - host.scrollTop - host.clientHeight))
  }
  assert.deepEqual(gaps, Object.fromEntries(CHATS.slice(1).map(id => [id, 0])))
  await page.waitForFunction(() => Object.values(window.__jsonlEntries).every(rows => rows.length < 300))
  assert.equal(await page.evaluate(() => Object.keys(window.__jsonlEntries).length), CHATS.length)
})
