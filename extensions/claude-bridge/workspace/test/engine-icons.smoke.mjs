import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile, mkdir } from 'node:fs/promises'
import { createServer } from 'node:http'
import { chromium } from 'playwright'

// Build with Vite's engine-icons-fixture mode first. This is an isolated,
// authless client fixture, not a connection to a running Bridge installation.
test('engine brands across menus, tabs, history and switch notices', { skip: !process.env.BRIDGE_ENGINE_ICONS_FIXTURE }, async () => {
  const html = await readFile(process.env.BRIDGE_ENGINE_ICONS_FIXTURE)
  const server = createServer((_req, res) => { res.setHeader('Content-Type', 'text/html'); res.end(html) })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const browser = await chromium.launch({ headless: true })
  try {
    for (const width of [390, 1440]) for (const theme of ['dark', 'light']) {
      const page = await browser.newPage({ viewport: { width, height: 1200 } })
      const errors = []
      page.on('pageerror', error => errors.push(error.message))
      await page.route('https://**', route => route.abort())
      await page.goto(`http://127.0.0.1:${server.address().port}`)
      await page.evaluate(theme => document.documentElement.dataset.theme = theme, theme)
      const colours = { claude: 'rgb(219, 109, 40)', codex: 'rgb(63, 185, 80)', antigravity: 'rgb(88, 166, 255)' }
      for (const [engine, colour] of Object.entries(colours)) {
        for (const scope of ['.ws-session-tabs', '.ws-sidebar', '.notices [data-engine-switch]']) {
          const icons = page.locator(`${scope} svg[data-engine-icon="${engine}"]`)
          assert.ok(await icons.count() > 0, `${scope}: ${engine}`)
          for (const icon of await icons.all()) {
            const metrics = await icon.evaluate(el => ({ colour: getComputedStyle(el).color, w: el.getBoundingClientRect().width, h: el.getBoundingClientRect().height, paths: el.querySelectorAll('path').length }))
            assert.equal(metrics.colour, colour)
            assert.equal(metrics.w, metrics.h)
            assert.ok(metrics.paths > 0)
          }
        }
      }
      await page.locator('.perm-trigger').click()
      for (const submenu of ['claude', 'main-agent']) {
        const row = page.locator(`[data-menu-row="${submenu}"]`)
        if (width < 600) await row.click()
        else await row.hover()
        await page.getByRole('menu', { name: submenu === 'claude' ? 'Claude' : 'Main agent for new chats', exact: true }).waitFor({ state: 'visible' })
        if (process.env.BRIDGE_ENGINE_ICONS_SHOTS) {
          await mkdir(process.env.BRIDGE_ENGINE_ICONS_SHOTS, { recursive: true })
          await page.screenshot({ path: `${process.env.BRIDGE_ENGINE_ICONS_SHOTS}/${theme}-${width}-${submenu}.png`, fullPage: true })
        }
      }
      assert.deepEqual(errors, [])
      await page.close()
    }
  } finally { await browser.close(); await new Promise(resolve => server.close(resolve)) }
})
