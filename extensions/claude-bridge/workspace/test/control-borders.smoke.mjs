import './linux-browser-only.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { previewFixture } from './fixtures/preview-fixture.mjs'

/** The fields and outlined buttons on the screen that neither their outline nor
 *  their own colour sets apart from what lies behind them. */
function faintControls() {
  const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true })
  const colour = css => {
    canvas.clearRect(0, 0, 1, 1); canvas.fillStyle = css; canvas.fillRect(0, 0, 1, 1)
    const [r, g, b, a] = canvas.getImageData(0, 0, 1, 1).data
    return [r, g, b, a / 255]
  }
  const over = (top, below) => below.map((value, i) => top[i] * top[3] + value * (1 - top[3]))
  const light = rgb => rgb.map(v => v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)
    .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0)
  const contrast = (a, b) => (Math.max(light(a), light(b)) + 0.05) / (Math.min(light(a), light(b)) + 0.05)
  const behind = element => {
    const layers = []
    for (let at = element; at; at = at.parentElement) layers.unshift(colour(getComputedStyle(at).backgroundColor))
    return layers.reduce((below, layer) => over(layer, below), [255, 255, 255])
  }
  return [...document.querySelectorAll('input:not([type=checkbox], [type=radio]), select, textarea, button, [role=group]')].flatMap(control => {
    const style = getComputedStyle(control)
    const field = control.matches('input, select, textarea')
    if (!control.checkVisibility({ visibilityProperty: true, opacityProperty: true }) || control.closest('.xterm')) return []
    if (!field && (style.borderTopStyle === 'none' || colour(style.borderTopColor)[3] === 0)) return []
    const page = behind(control.parentElement), own = behind(control)
    const edge = Math.max(contrast(over(colour(style.borderTopColor), own), page), contrast(own, page))
    return edge < 1.25 ? [`${control.getAttribute('aria-label') || control.placeholder || control.textContent.trim()} (${edge.toFixed(2)})`] : []
  })
}

/** The controls whose letters are neither the page's nor of one width. A browser
 *  gives buttons and fields a font of its own when no rule says otherwise. */
function strangeFonts() {
  const page = getComputedStyle(document.body).fontFamily
  return [...document.querySelectorAll('button, input:not([type=checkbox], [type=radio]), select, textarea')]
    .filter(control => control.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && !control.closest('.xterm'))
    .map(control => [control.getAttribute('aria-label') || control.placeholder || control.textContent.trim(), getComputedStyle(control).fontFamily])
    .filter(([, font]) => font !== page && !/mono|consolas/i.test(font))
    .map(([name, font]) => `${name}: ${font}`)
}

for (const theme of ['light', 'dark']) test(`every field and outlined button of the settings is seen in the ${theme} theme and has the font of the page`, { timeout: 60_000 }, async t => {
  const fixture = await previewFixture(t, {})
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1200, height: 760 }, colorScheme: theme })
  page.setDefaultTimeout(8000)
  await fixture.openPage(page)
  await page.getByRole('button', { name: 'Customize', exact: true }).click()
  await page.evaluate(name => document.documentElement.setAttribute('data-theme', name), theme)
  const sections = page.locator('.ws-settings-nav button')
  await sections.filter({ hasText: 'Stats' }).waitFor()
  const names = (await sections.allInnerTexts()).map(name => name.trim()).filter(name => !name.endsWith('Sessions'))
  assert.ok(names.includes('Plugins') && names.includes('MCP Servers'), names.join())
  const faint = {}, strange = {}
  const look = async name => {
    await page.waitForTimeout(300)
    const found = await page.evaluate(faintControls), fonts = await page.evaluate(strangeFonts)
    if (found.length) faint[name] = found
    if (fonts.length) strange[name] = fonts
  }
  for (const name of names) {
    await sections.filter({ hasText: name }).first().click()
    await look(name)
    if (name !== 'MCP Servers') continue
    await page.getByRole('button', { name: 'Add connector' }).click()
    await look('a new connector')
  }
  assert.deepEqual({ faint, strange }, { faint: {}, strange: {} })
})
