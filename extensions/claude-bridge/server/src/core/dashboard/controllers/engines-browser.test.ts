import { expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Hono } from 'hono'
import { registerEngineRoutes, type engineAdminDeps } from './engines'
import { engineEnabled, setEngineEnabled } from '../../engine/engine-enablement'

const settings = vi.hoisted(() => ({ value: '{}' }))
vi.mock('../../config/settings', () => ({
  getSetting: () => settings.value,
  setSetting: async (_key: string, value: string) => {
    settings.value = value
  },
}))

function removeFixture(root: string): void {
  if (
    path.dirname(path.resolve(root)) !== path.resolve(os.tmpdir()) ||
    !path.basename(root).startsWith('engine-dashboard-')
  )
    throw new Error('Unexpected fixture root')
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
}

// Same opt-in disposable Chromium gate as stats-jsonl-download.test.ts. All
// provider data is synthetic; no CLI, account or production server is used.
it.skipIf(process.env.BRIDGE_BROWSER_ACCEPTANCE !== '1')(
  'renders and operates registry engine cards at desktop and narrow widths',
  async () => {
    const { serve } = await import('@hono/node-server')
    const { build } = await import('esbuild')
    const { default: puppeteer } = await import('puppeteer-core')
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-dashboard-'))
    const bundle = await build({
      stdin: {
        contents: `import {render} from 'preact';
        import {EngineCards} from './src/components/dashboard/EngineCards';
        import {EngineFilterTabs} from './src/components/dashboard/engine';
        import styles from './src/SingleDashboard.module.css';
        import './src/assets/styles/variables.css'; import './src/assets/styles/global.css';
        render(<div class={styles.dashboard} style={{width:'100%',overflow:'auto'}}><h1>Engine fixture</h1><EngineFilterTabs/><div class={styles.statusRow}>
          <EngineCards/>
        </div></div>, document.getElementById('app'));`,
        resolveDir: path.resolve('src/ui'),
        sourcefile: 'fixture.tsx',
        loader: 'tsx',
      },
      bundle: true,
      write: false,
      format: 'iife',
      platform: 'browser',
      jsx: 'automatic',
      jsxImportSource: 'preact',
      outfile: 'fixture.js',
    })
    const app = new Hono()
    settings.value = '{}'
    let missing = false
    let failed = false
    let signedIn = false
    let writes = 0
    const deps: typeof engineAdminDeps = {
      cli: async () => ({
        available: !missing,
        version: missing ? null : 'synthetic-1',
        reason: missing ? 'CLI is not installed' : null,
      }),
      enabled: engineEnabled,
      setEnabled: async (id, value) => {
        await setEngineEnabled(id, value)
        writes++
      },
      account: async (id) => ({
        loggedIn: id === 'antigravity' ? null : signedIn,
        error: failed && id !== 'antigravity' ? 'Synthetic account check failed' : null,
      }),
    }
    registerEngineRoutes(app, deps)
    app.get('/api/dashboard/codex/account', (c) =>
      c.json({ loggedIn: false, email: null, planType: null, accountType: null, pendingLogin: null, error: null }),
    )
    app.get('/', (c) =>
      c.html(
        '<html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/fixture.css"></head><body style="padding:12px"><div id="app"></div><script src="/fixture.js"></script></body></html>',
      ),
    )
    for (const file of bundle.outputFiles!) {
      const name = path.basename(file.path)
      app.get('/' + name, (c) =>
        c.body(file.text, 200, { 'Content-Type': name.endsWith('.css') ? 'text/css' : 'application/javascript' }),
      )
    }
    const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
    await new Promise<void>((resolve) => server.once('listening', resolve))
    const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`
    const browser = await puppeteer.launch({
      executablePath: process.env.BRIDGE_BROWSER_EXECUTABLE,
      headless: true,
      userDataDir: path.join(root, 'profile'),
    })
    try {
      const page = await browser.newPage()
      const errors: string[] = []
      page.on('pageerror', (error) => errors.push(String(error)))
      const artifacts = process.env.BRIDGE_ENGINE_GATE_ARTIFACTS
      if (artifacts) fs.mkdirSync(artifacts, { recursive: true })
      await page.setViewport({ width: 1440, height: 1050 })
      await page.goto(origin)
      await page.waitForFunction("document.body.textContent.includes('No data yet')")
      expect(await page.$$eval('input[type=checkbox]', (inputs) => inputs.length)).toBe(3)
      expect(
        await page.$$eval('input:not([type=checkbox])', (inputs) =>
          inputs.every((input) => (input as unknown as { disabled: boolean }).disabled),
        ),
      ).toBe(true)
      expect(await page.$eval('button[aria-pressed]:last-child', (button) => button.textContent)).toBe('Antigravity')
      expect(await page.evaluate("document.body.textContent.includes('Unknown')")).toBe(true)
      expect(
        await page.$$eval(
          'button',
          (buttons) => buttons.find((b) => b.textContent?.includes('Sign in with Antigravity'))?.disabled,
        ),
      ).toBe(true)
      if (artifacts) await page.screenshot({ path: path.join(artifacts, 'engines-desktop.png'), fullPage: true })
      await page.click('input[type=checkbox]')
      await page.waitForFunction("!document.querySelector('input[type=checkbox]')?.disabled")
      expect(engineEnabled('claude')).toBe(false)
      expect(writes).toBe(1)
      expect(JSON.parse(settings.value)).toEqual({ claude: false })
      await page.click('input[aria-label="Enable ChatGPT"]')
      await page.waitForFunction(
        "document.body.textContent.includes('at least one runnable engine must remain enabled')",
      )
      expect(engineEnabled('codex')).toBe(true)
      expect(
        await page.$eval(
          'input[aria-label="Enable ChatGPT"]',
          (input) => (input as unknown as { checked: boolean }).checked,
        ),
      ).toBe(true)
      expect(writes).toBe(1)
      if (artifacts)
        await page.screenshot({ path: path.join(artifacts, 'engines-last-enabled-conflict.png'), fullPage: true })
      for (const state of ['missing', 'error', 'signed-in'] as const) {
        missing = state === 'missing'
        failed = state === 'error'
        signedIn = state === 'signed-in'
        await page.click('button[title="Refresh Antigravity"]')
        const needle = missing ? 'CLI is not installed' : failed ? 'Check failed' : 'Signed in'
        await page.waitForFunction(`document.body.textContent.includes(${JSON.stringify(needle)})`)
      }
      await page.setViewport({ width: 360, height: 900 })
      expect(await page.evaluate('document.documentElement.scrollWidth <= innerWidth')).toBe(true)
      if (artifacts) await page.screenshot({ path: path.join(artifacts, 'engines-narrow.png'), fullPage: true })
      await page.evaluate(
        "document.querySelector('#app > div').scrollTo(0, document.querySelector('#app > div').scrollHeight)",
      )
      if (artifacts) await page.screenshot({ path: path.join(artifacts, 'engines-narrow-bottom.png'), fullPage: true })
      expect(errors).toEqual([])
    } finally {
      await browser.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      removeFixture(root)
    }
  },
  30_000,
)
