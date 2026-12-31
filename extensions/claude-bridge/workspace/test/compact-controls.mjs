import assert from 'node:assert/strict'

export async function checkCompactControls(page, tabId) {
  const update = state => page.evaluate(([id, value]) => window.postMessage({
    kind: 'event', channel: 'connection-state-changed', args: [id, value],
  }, '*'), [tabId, state])
  await update({ status: 'connecting', transportFailure: 'refused', retryAttempt: 4, nextRetryAt: Date.now() + 30000 })
  const retry = page.getByRole('button', { name: 'Refused. Reconnect now' })
  await retry.waitFor({ timeout: 2500 })
  for (const width of [200, 232, 280, 320, 360, 480]) {
    await page.setViewportSize({ width, height: 600 })
    const layout = await page.locator('#chat-header').evaluate(el => ({
      fits: el.scrollWidth <= el.clientWidth,
      title: el.querySelector('.session-title').clientWidth,
      name: el.querySelector('.session-title').getAttribute('aria-label'),
      shown: el.querySelector('.retry-reason span').clientWidth > 0,
    }))
    assert.ok(layout.fits && layout.title >= 28, 'Retry header at ' + width)
    assert.equal(layout.name, 'Parity fixture')
    assert.equal(layout.shown, width >= 280)
    if (width === 320 && process.env.BRIDGEWEB_ACC_CONTAINER)
      await page.locator('#chat-header').screenshot({ path: '/reports/retry.png' })
  }
  await update({ status: 'connected' })
  await page.getByRole('button', { name: 'Reconnect session' }).waitFor({ timeout: 2500 })
  assert.equal(await page.locator('.retry-reason').count(), 0)
  for (const size of [360, 320, 280, 232]) {
    await page.setViewportSize({ width: size, height: 600 })
    await checkLabels(page, size)
  }
}

async function checkLabels(page, width) {
  const controls = page.locator('#input-controls .perm-trigger')
  const labels = await controls.evaluateAll(buttons => buttons.map(button => {
    const label = button.querySelector('span')
    return { text: label.textContent, title: button.title, width: label.clientWidth, clipped: label.scrollWidth > label.clientWidth + 1 }
  }))
  assert.equal(labels.length, 2)
  // The permission control becomes an icon. The narrowest model label
  // uses an ellipsis and keeps its full name in the tooltip.
  assert.ok(labels[1].width > 0 && (width === 232 || !labels[1].clipped), width + ': ' + JSON.stringify(labels))
  assert.equal(labels[0].title, 'Bypass permissions')
  assert.match(labels[1].title, /GPT-6\.3 Astra/)
  await page.getByRole('button', { name: 'Bypass permissions', exact: true }).waitFor({ timeout: 2000 })
  assert.equal(labels[1].text, 'GPT-6.3 Astra')
}
