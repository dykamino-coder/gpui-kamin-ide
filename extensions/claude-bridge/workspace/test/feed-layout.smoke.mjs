import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdir } from 'node:fs/promises'
import { userBubbleFixture, bubblePrompt } from './user-bubble-fixture.mjs'

// Synthetic feed in the shipped chat page: two engines with a switch between
// them, step folds, and user bubbles in every delivery state.
let ord = 1
const at = () => new Date(Date.parse('2026-12-17T10:00:00Z') + ord * 60_000).toISOString()
const answer = (id, engine, model, text) => ({ type: 'assistant', uuid: id, engine, model, _ord: ++ord, timestamp: at(),
  message: { id: `m-${id}`, role: 'assistant', model, content: [{ type: 'text', text }] } })
const tool = (id, engine, model) => ({ type: 'assistant', uuid: id, engine, model, _ord: ++ord, timestamp: at(),
  message: { id: `m-${id}`, role: 'assistant', model, content: [{ type: 'tool_use', id: `t-${id}`, name: 'Bash', input: { command: 'ls' } }] } })
const result = id => ({ type: 'user', uuid: `r-${id}`, _ord: ++ord, timestamp: at(),
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `t-${id}`, content: 'ok' }] } })
const rows = [
  bubblePrompt('ask', 'Roll out both apps and check CI.', ++ord),
  answer('a1', 'claude', 'claude-sonnet-5-5', 'Rolling out both apps; checking CI, the versions and the manifests first.'),
  tool('s1', 'claude', 'claude-sonnet-5-5'), result('s1'),
  answer('a2', 'claude', 'claude-sonnet-5-5', '`client-360` merged into `test` and its backend tests passed.'),
  tool('s2', 'codex', 'gpt-fake'), result('s2'),
  answer('a3', 'codex', 'gpt-fake', 'After the switch: both builds passed and the rollout to test started.'),
  tool('s3', 'codex', 'gpt-fake'), result('s3'),
  answer('a4', 'codex', 'gpt-fake', 'On test `client-360` returns 502 for `/manifest.json`; production is untouched.'),
  bubblePrompt('short', 'ok', ++ord),
  bubblePrompt('long', Array.from({ length: 24 }, (_, i) => `Line ${i + 1} of a long pasted request`).join('\n'), ++ord),
  bubblePrompt('sending', 'Restart the pod after the manifest fix.', ++ord),
  bubblePrompt('queued', 'Also bump the chart version.', ++ord),
  bubblePrompt('failed', 'This one did not reach the CLI.', ++ord),
]

test('every message opens with one meta line, assistant icons sit in a fixed gutter on it, nothing under the text', { timeout: 90000 }, async t => {
  const { page, emit } = await userBubbleFixture(t, rows)
  await emit('session:submission', { id: 'sending', state: 'sending', actions: [] })
  await emit('session:submission', { id: 'queued', state: 'queued', actions: ['push', 'interrupt', 'cancel'] })
  await emit('session:submission', { id: 'failed', state: 'uncertain', actions: ['dismiss'] })
  await page.locator('.submission-status[data-state="uncertain"]').waitFor()
  for (const width of [320, 420, 1400]) {
    await page.setViewportSize({ width, height: 2400 })
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    if (process.env.BUBBLE_EVIDENCE) {
      await mkdir(process.env.BUBBLE_EVIDENCE, { recursive: true })
      await page.screenshot({ path: `${process.env.BUBBLE_EVIDENCE}/feed-${width}.png`, fullPage: true })
    }
    const feed = await page.evaluate(() => {
      const box = el => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom } }
      const painted = el => { const r = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)) }
      return {
        messages: [...document.querySelectorAll('.assistant-message')].map(message => {
          const icon = message.querySelector('.assistant-author-icon')
          return { engine: icon?.querySelector('[data-engine-icon]')?.getAttribute('data-engine-icon'),
            painted: !!icon && painted(icon), icon: icon && box(icon), text: box(message.querySelector('.block-text')),
            time: box(message.querySelector('.assistant-caption')) }
        }),
        steps: [...document.querySelectorAll('.turn-steps-mark')].map(box),
      }
    })
    assert.deepEqual(feed.messages.map(m => m.engine), ['claude', 'claude', 'codex', 'codex'], `${width}: every message names its engine`)
    const column = feed.messages[0].text.left
    for (const m of feed.messages) {
      assert.ok(m.painted, `${width}: the icon is painted, not clipped`)
      assert.ok(m.icon.right <= m.text.left - 4, `${width}: the icon stays left of the text`)
      assert.ok(m.icon.top >= m.time.top - 1 && m.icon.bottom <= m.time.bottom + 1, `${width}: the icon sits on the meta line`)
      assert.ok(m.text.top >= m.time.bottom, `${width}: the text starts under the meta line`)
      assert.equal(m.text.left, column, `${width}: one text column`)
      assert.equal(m.time.left, column, `${width}: the time line on the text column`)
    }
    for (const mark of feed.steps) assert.equal(mark.left, column, `${width}: step rows on the text column`)

    const bubbles = await page.evaluate(() => [...document.querySelectorAll('.user-message')].map(row => {
      const bubble = row.querySelector('.user-bubble'), meta = bubble.querySelector('.user-message-meta')
      const css = getComputedStyle(bubble), time = meta.firstElementChild
      return { first: bubble.firstElementChild === meta,
        band: bubble.getBoundingClientRect().bottom - parseFloat(css.paddingBottom) - bubble.lastElementChild.getBoundingClientRect().bottom,
        title: time.getAttribute('title'), status: row.querySelector(':scope > .submission-status')?.getAttribute('data-state') ?? null,
        statusInside: !!bubble.querySelector('.submission-status') }
    }))
    assert.equal(bubbles.length, 6)
    for (const b of bubbles) {
      assert.ok(b.first, `${width}: the meta line opens the bubble`)
      assert.ok(Math.abs(b.band) < 1, `${width}: no empty band under the text (${b.band})`)
      assert.match(b.title ?? '', /2026/, `${width}: the full date stays in the time's tooltip`)
      assert.equal(b.statusInside, false, `${width}: queue state and controls stay outside the bubble`)
    }
    assert.deepEqual(bubbles.map(b => b.status), [null, null, null, 'sending', 'queued', 'uncertain'])

    for (const bubble of await page.locator('.user-bubble').all()) {
      const before = await bubble.evaluate(el => {
        const meta = el.querySelector('.user-message-meta'), time = meta.firstElementChild
        return [el.getBoundingClientRect().height, meta.getBoundingClientRect().top, time.getBoundingClientRect().left]
      })
      await bubble.hover()
      await page.waitForFunction(el => getComputedStyle(el.querySelector('.msg-actions')).opacity === '1', await bubble.elementHandle())
      const after = await bubble.evaluate(el => {
        const meta = el.querySelector('.user-message-meta'), time = meta.firstElementChild
        return [el.getBoundingClientRect().height, meta.getBoundingClientRect().top, time.getBoundingClientRect().left]
      })
      assert.deepEqual(after, before, `${width}: hover shows copy/save without moving anything`)
    }
    for (const message of await page.locator('.assistant-message').all()) {
      const box = el => [el.getBoundingClientRect().height, el.querySelector('.block-text').getBoundingClientRect().top,
        el.querySelector('.assistant-caption [title]').getBoundingClientRect().left]
      const before = await message.evaluate(box)
      await message.hover()
      await page.waitForFunction(el => getComputedStyle(el.querySelector('.msg-actions')).opacity === '1', await message.elementHandle())
      assert.deepEqual(await message.evaluate(box), before, `${width}: hover shows the assistant's copy/save without moving anything`)
    }
    await page.mouse.move(0, 0)
  }
})

// A card of the program: what a command answered, and the summaries.
const card = (uuid, subtype, content, more) => ({ type: 'system', subtype, uuid, _ord: ++ord, timestamp: at(), content, ...more })
const command = (uuid, name, output) => card(uuid, 'local_command', `<command-name>${name}</command-name><local-command-stdout>${output}</local-command-stdout>`)

test('the text of every card stands as far from its edge as in a message, and no card lies in a card', { timeout: 90000 }, async t => {
  const long = Array.from({ length: 30 }, (_, i) => `line ${i + 1} of a long output ${'with more words '.repeat(i % 9)}`).join('\n')
  const { page } = await userBubbleFixture(t, [
    bubblePrompt('first', 'Rename it.', ++ord), command('rename', '/rename', 'Session renamed to: greeting-project-setup'), command('context', '/context', long),
    card('away', 'away_summary', 'While you were away the tests passed and the branch was pushed.'),
    { ...bubblePrompt('summary', 'This session is being continued from a previous conversation.\n\nThe user asked for a rename.', ++ord), isCompactSummary: true },
    bubblePrompt('second', 'Check it.', ++ord), tool('c1', 'claude', 'claude-sonnet-5-5'), result('c1'), command('inside', '/status', 'All is well'),
    tool('c2', 'claude', 'claude-sonnet-5-5'), result('c2'), answer('done', 'claude', 'claude-sonnet-5-5', 'Checked.'),
  ])
  await page.locator('.jsonl-entry-system').first().waitFor()
  const steps = page.locator('button.turn-steps-summary[aria-expanded="false"]')
  while (await steps.count()) await steps.first().click()
  for (const theme of ['dark', 'light']) for (const width of [320, 1100]) {
    await page.evaluate(name => document.documentElement.setAttribute('data-theme', name), theme)
    await page.setViewportSize({ width, height: 2400 })
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    if (process.env.BUBBLE_EVIDENCE) await page.screenshot({ path: `${process.env.BUBBLE_EVIDENCE}/cards-${theme}-${width}.png`, fullPage: true })
    const { message, cards } = await page.evaluate(() => {
      const edge = el => {
        const box = el.getBoundingClientRect(), drawn = [...el.querySelectorAll('*')].filter(e => !e.children.length || e.matches('i, svg')).map(e => e.getBoundingClientRect()).filter(r => r.width && r.height)
        return { left: Math.round(Math.min(...drawn.map(r => r.left)) - box.left), right: Math.round(box.right - Math.max(...drawn.map(r => r.right))), pad: getComputedStyle(el).padding }
      }
      return { message: edge(document.querySelector('.user-bubble')), cards: [...document.querySelectorAll('.jsonl-entry-system')].map(el => ({ text: el.innerText.slice(0, 60), ...edge(el),
        within: [...el.querySelectorAll('div')].filter(e => getComputedStyle(e).backgroundColor !== 'rgba(0, 0, 0, 0)' || parseFloat(getComputedStyle(e).borderLeftWidth)).length })) }
    })
    const at = `${theme} ${width}`
    assert.ok(cards.length >= 4, `${at}: ${cards.length} cards`)
    for (const { text, left, right, pad, within } of cards) {
      assert.equal(left, message.left, `${at}: the left edge of ${text}`)
      assert.ok(right >= message.left, `${at}: the right edge of ${text}: ${right}`)
      assert.equal(pad, message.pad, `${at}: the padding of ${text}`)
      assert.equal(within, 0, `${at}: a card inside ${text}`)
    }
  }
})

test('a hint of the page lies over the colour of its chat, and a name that is seen whole has none', { timeout: 90000 }, async t => {
  const { page } = await userBubbleFixture(t, rows)
  const name = text => page.evaluate(title => window.postMessage({ kind: 'event', channel: 'tab:list-changed',
    args: [[{ id: 'bubble-fixture', status: 'connected', engine: 'claude', cwd: '/workspace', sessionTitle: title }], Date.now()] }, '*'), text)
  const title = page.locator('.session-title'), hint = page.locator('.js-tooltip')
  await page.setViewportSize({ width: 420, height: 800 })
  await page.evaluate(() => { for (const [name, value] of [['--kamin-head', '48px'], ['--kamin-head-tint', 'rgb(0 200 80)']]) document.documentElement.style.setProperty(name, value) })
  // One point of the page as it is painted.
  const pixel = async (x, y) => {
    const png = await page.screenshot({ clip: { x: Math.round(x), y, width: 1, height: 1 } })
    return page.evaluate(async bytes => {
      const context = new OffscreenCanvas(1, 1).getContext('2d')
      context.drawImage(await createImageBitmap(new Blob([new Uint8Array(bytes)])), 0, 0)
      return [...context.getImageData(0, 0, 1, 1).data]
    }, [...png])
  }
  const apart = (a, b) => Math.max(...a.map((v, i) => Math.abs(v - b[i])))
  await name('A name')
  await title.filter({ hasText: /^A name$/ }).hover()
  await page.waitForTimeout(100)
  assert.equal(await hint.count(), 0, 'the name is seen whole')
  await page.mouse.move(210, 600)
  await name('A very long name of a chat that does not fit into the head of a narrow panel')
  await title.filter({ hasText: 'A very long name' }).waitFor()
  const line = 47
  assert.ok(apart(await pixel(210, line), await pixel(210, line - 6)) > 40, 'the line is drawn')
  await title.hover()
  await hint.waitFor()
  const box = await hint.boundingBox()
  assert.ok(box.y < 46 && box.y + box.height > 50, `the hint lies over the line: ${JSON.stringify(box)}`)
  // The edge of the hint is a little darker than its middle.
  const through = apart(await pixel(box.x + 7, line), await pixel(box.x + 7, line + 5))
  assert.ok(through < 5, `the line is seen through the hint: ${through}`)
})
