import { expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Hono } from 'hono'
import { ADMIN_ENGINES } from '../../engine/engines'
import { registerEngineRoutes } from './engines'
import { engineEnabled, setEngineEnabled } from '../../engine/engine-enablement'
import type { NetworkSnapshot } from '../../../shared/network-check'

const settings = vi.hoisted(() => ({ value: '{}' }))
vi.mock('../../config/settings', () => ({
  primeSettingsCache: async () => {},
  getSetting: () => settings.value,
  setSetting: async (_key: string, value: string) => {
    settings.value = value
  },
}))

// Изолированная проверка собранной панели: синтетические API и WebSocket,
// временный профиль Chrome; работающий Bridge и CLI не используются.
it.skipIf(process.env.BRIDGE_BROWSER_ACCEPTANCE !== '1')(
  'keeps registry cards and console usable at desktop and phone widths',
  async () => {
    const { serve } = await import('@hono/node-server')
    const { serveStatic } = await import('@hono/node-server/serve-static')
    const { default: puppeteer } = await import('puppeteer-core')
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-dashboard-'))
    const app = new Hono()
    const engines = ADMIN_ENGINES
    settings.value = JSON.stringify(Object.fromEntries(engines.map((e) => [e.id, true])))
    let missing = false
    let failed = false
    let signedIn = false
    let loading = false
    let releaseInventory = () => {}
    let networkStarted = false
    let networkPolls = 0
    let networkPostAttempts = 0
    const networkFixture = (): NetworkSnapshot => {
      const running = networkStarted && networkPolls++ === 0
      const route = {
        enabled: true,
        applies: true,
        address: 'proxy.example:8080',
        source: 'Dashboard setting: https_proxy',
        tlsVerify: true,
      }
      return {
        id: networkStarted ? 'fixture-run' : null,
        running,
        startedAt: networkStarted ? '2026-12-03T00:00:00Z' : null,
        finishedAt: networkStarted && !running ? '2026-12-03T00:00:01Z' : null,
        currentProxy: route,
        groups: engines.map((engine) => ({
          id: engine.id,
          name: engine.displayName,
          icon: engine.icon,
          route,
          rows: (['DNS', 'TCP', 'TLS', 'HTTP'] as const).map((stage, index) => ({
            id: `${engine.id}-${index}`,
            url: `https://${'long-address-'.repeat(9)}${index}.example/`,
            purpose: `${stage} fixture endpoint`,
            required: index === 2,
            actor: 'server',
            method: 'GET',
            expectedStatuses: [401],
            route,
            state: !networkStarted ? 'idle' : running ? 'running' : 'done',
            result:
              !networkStarted || running
                ? null
                : {
                    reachable: false,
                    stage,
                    code: ['ENOTFOUND', 'ECONNREFUSED', 'CERT_HAS_EXPIRED', 'ETIMEDOUT'][index]!,
                    error: `Full ${stage} error text from the fixture`,
                    status: null,
                    elapsedMs: 123,
                    checkedAt: '2026-12-03T00:00:01Z',
                    dns: '127.0.0.1',
                    tcp: index > 1,
                    tls: null,
                    certificate: null,
                  },
          })),
        })),
      }
    }
    app.get('/api/dashboard/network-check', (c) => c.json(networkFixture()))
    app.post('/api/dashboard/network-check', (c) => {
      if (++networkPostAttempts === 1) return c.json({ error: 'Start did not reach the runner' }, 503)
      networkStarted = true
      networkPolls = 0
      return c.json(networkFixture(), 202)
    })
    app.use('/api/dashboard/engines', async (_c, next) => {
      if (loading)
        await new Promise<void>((resolve) => {
          releaseInventory = resolve
        })
      await next()
    })
    registerEngineRoutes(app, {
      cli: async () => ({
        available: !missing,
        version: missing ? null : '1.5.20',
        reason: missing ? 'CLI is not installed' : null,
      }),
      enabled: engineEnabled,
      setEnabled: setEngineEnabled,
      account: async (id) => ({
        loggedIn: id === 'antigravity' ? false : signedIn,
        error: failed ? 'Account check failed; try refreshing' : null,
      }),
      details: async (id) => ({
        models: 4,
        defaultModel: 'fixture-default-model',
        accountSnapshot: {
          email: `${id}@example.com`,
          plan: 'Fixture plan',
          observedAt: '2026-12-03T00:00:00Z',
          errors: [],
          windows: [
            {
              id: 'five_hour',
              label: '5-hour limit',
              scope: 'All models',
              usedPercent: 25,
              resetsAt: '2026-12-03T05:00:00Z',
            },
            {
              id: 'seven_day',
              label: 'Weekly limit',
              scope: 'All models',
              usedPercent: 45,
              resetsAt: '2026-12-08T00:00:00Z',
            },
          ],
        },
        network: { proxy: false, tlsVerify: true },
      }),
      usage: async () => ({ inputTokens: 1200, outputTokens: 300 }),
      historyModels: async () => 4,
    })
    app.get('/api/engines/:id/account/status', (c) =>
      c.json({
        loggedIn: signedIn,
        email: null,
        planType: null,
        accountType: null,
        pendingLogin: null,
        error: failed ? { kind: 'other', message: 'Account check failed; try refreshing', detail: '' } : null,
      }),
    )
    app.get('/api/engines/:id/account/limits', (c) => c.json({ limits: null }))
    app.get('/api/dashboard/*', (c) => {
      const route = c.req.path.replace('/api/dashboard/', '')
      const fixtures: Record<string, unknown> = {
        'auth/session': { enabled: false, authenticated: true },
        status: {
          version: '0.3.2',
          nodeVersion: 'v22.14.0',
          os: 'Linux',
          codex: { available: true },
          db: { type: 'duckdb', version: '1.4.1', sizeBytes: 8388608 },
        },
        sessions: { sessions: [] },
        requests: [],
        users: [],
        'stats/timeseries': [],
        'mcp-report': { rows: [], servers: [], sessionLimit: 1000, observedSessions: 0, wastedBytes: 0 },
        'users/time-series': [],
        'auth-status': { loggedIn: false },
        usage: { state: 'complete', windows: [], observedAt: '2026-11-30T12:00:00Z' },
        'codex/account': {
          loggedIn: signedIn,
          email: null,
          planType: null,
          accountType: null,
          pendingLogin: null,
          error: failed ? { code: 'CHECK_FAILED', message: 'Account check failed; try refreshing' } : null,
        },
        'codex/limits': { limits: null },
      }
      return route in fixtures ? c.json(fixtures[route]) : c.json({ error: 'No fixture data' }, 503)
    })
    const dashboard = fileURLToPath(new URL('../../../../dist/dashboard/', import.meta.url))
    app.use('/ui/*', serveStatic({ root: dashboard, rewriteRequestPath: (p) => p.replace(/^\/ui/, '') }))
    app.get('/ui/*', (c) => c.html(fs.readFileSync(path.join(dashboard, 'index.html'), 'utf8')))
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
      await page.evaluateOnNewDocument(`(() => {
        // Ни одно соединение с терминалом не покидает фикстуру.
        Object.assign(window, { WebSocket: class {
          static OPEN = 1
          readyState = 1
          onopen
          constructor() { setTimeout(() => this.onopen?.(), 10) }
          send() {}
          close() { this.readyState = 3 }
        } })
      })()`)
      const artifacts = process.env.BRIDGE_ENGINE_GATE_ARTIFACTS
      const baseline = process.env.BRIDGE_ENGINE_GATE_BASELINE === '1'
      if (artifacts) fs.mkdirSync(artifacts, { recursive: true })
      for (const width of [1920, 1440, 1024, 390]) {
        await page.setViewport({ width, height: 1100 })
        loading = true
        await page.goto(origin + '/ui/')
        await page.waitForFunction("document.body.textContent.includes('Loading engines…')")
        expect(await page.evaluate("document.body.textContent.includes('No enabled engines')")).toBe(false)
        if (artifacts)
          await page.screenshot({ path: path.join(artifacts, `dashboard-loading-${width}.png`), fullPage: true })
        loading = false
        releaseInventory()
        await page.waitForFunction("document.body.textContent.includes('Sign in with Antigravity')")
        await page.evaluate('document.fonts.ready')
        if (!baseline) {
          expect(await page.$$eval('[data-engine-card]', (cards) => cards.length)).toBe(engines.length)
          expect(await page.$$eval('[role=switch]', (switches) => switches.length)).toBe(engines.length)
          expect(await page.$eval('[data-engine-card="antigravity"]', (card) => card.textContent)).toContain(
            'Not signed in',
          )
          for (const engine of engines) {
            const selector = `[data-engine-card="${engine.id}"]`
            expect(
              await page.$$eval(`${selector} [role=progressbar]`, (bars) =>
                bars.map((bar) => bar.getAttribute('aria-valuenow')),
              ),
            ).toEqual([])
            expect(await page.$eval(`${selector} details`, (details) => details.hasAttribute('open'))).toBe(false)
            expect(await page.$eval(selector, (card) => card.textContent)).not.toContain('Quotas')
            expect(await page.$$eval(`${selector} details [role=progressbar]`, (bars) => bars.length)).toBe(0)
          }
          const layout = await page.$$eval('[data-engine-card]', (cards) =>
            cards.map((card) => ({
              labels: [...card.querySelector('dl')!.querySelectorAll('dt')].map((dt) => dt.textContent).join('|'),
              // The account button and the Enabled row sit at the same height on every card.
              slot: Math.round(
                card.querySelector('[data-engine-sign-in],[data-engine-sign-out]')!.getBoundingClientRect().top -
                  card.getBoundingClientRect().top,
              ),
              enabled: Math.round(
                card.querySelector('[role=switch]')!.getBoundingClientRect().top - card.getBoundingClientRect().top,
              ),
              // Every data row starts at the same height on every card.
              rows: [...card.querySelector('dl')!.querySelectorAll('dt')]
                .map((dt) => Math.round(dt.getBoundingClientRect().top - card.getBoundingClientRect().top))
                .join(','),
            })),
          )
          expect(new Set(layout.map((card) => card.labels)).size).toBe(1)
          expect(new Set(layout.map((card) => card.slot)).size).toBe(1)
          expect(new Set(layout.map((card) => card.enabled)).size).toBe(1)
          expect(new Set(layout.map((card) => card.rows)).size).toBe(1)
          const sizes = await page.$$eval('[data-engine-card]', (cards) =>
            cards.map((card) => {
              const box = card.getBoundingClientRect()
              return { width: box.width, height: box.height }
            }),
          )
          expect(new Set(sizes.map((box) => Math.round(box.width))).size).toBe(1)
          expect(await page.evaluate('document.documentElement.scrollWidth <= innerWidth')).toBe(true)
          expect(
            await page.$$eval('[data-engine-sign-in]', (buttons) => buttons.every((b) => !!b.querySelector('i,svg'))),
          ).toBe(true)
          expect(
            await page.$$eval('[data-engine-sign-in]', (buttons) =>
              buttons.every((b) => b.getAttribute('data-primary') === 'true'),
            ),
          ).toBe(true)
          await page.focus('[role=switch]')
          await page.keyboard.press('Tab')
          await page.keyboard.down('Shift')
          await page.keyboard.press('Tab')
          await page.keyboard.up('Shift')
          expect(
            await page.evaluate('getComputedStyle(document.querySelector("[role=switch]")).outlineStyle'),
          ).not.toBe('none')
        }
        if (artifacts) await page.screenshot({ path: path.join(artifacts, `dashboard-${width}.png`), fullPage: true })
        if (artifacts && width === 390) {
          for (const engine of engines) {
            const card = await page.$(`[data-engine-card="${engine.id}"]`)
            await card!.screenshot({ path: path.join(artifacts, `card-${engine.id}-${width}.png`) })
          }
        }
        loading = true
        await page.goto(origin + '/ui/console')
        await page.waitForFunction("document.body.textContent.includes('Loading engines…')")
        expect(await page.evaluate("document.body.textContent.includes('No enabled engines')")).toBe(false)
        if (artifacts)
          await page.screenshot({ path: path.join(artifacts, `console-loading-${width}.png`), fullPage: true })
        loading = false
        releaseInventory()
        await page.waitForSelector('[aria-label="Terminal engine"]')
        for (const engine of engines) {
          const label = baseline && engine.id === 'codex' ? 'Codex' : engine.displayName
          const clicked = await page.$$eval(
            '[aria-label="Terminal engine"] button',
            (buttons, name) => {
              const button = buttons.find((b) => b.textContent?.trim() === name) as unknown as
                { click(): void } | undefined
              button?.click()
              return !!button
            },
            label,
          )
          if (!baseline) {
            expect(clicked).toBe(true)
            await page.waitForFunction(
              `document.querySelector('[data-terminal-title]')?.getAttribute('aria-label') === ${JSON.stringify(engine.console.title)}`,
            )
            expect(await page.$eval('[data-terminal-title]', (el) => el.textContent)).toContain('██')
            expect(
              await page.$$eval(
                '[aria-label="Terminal engine"] button[aria-pressed="true"]',
                (buttons) => buttons.length,
              ),
            ).toBe(1)
            expect(
              await page.evaluate(`(() => {
              const buttons = [...document.querySelectorAll('[aria-label="Terminal engine"] button')]
              const selected = buttons.find(button => button.getAttribute('aria-pressed') === 'true')
              return buttons.filter(button => getComputedStyle(button).borderColor === getComputedStyle(selected).borderColor).length
            })()`),
            ).toBe(1)
            expect(await page.evaluate('document.documentElement.scrollWidth <= innerWidth')).toBe(true)
            expect(
              await page.$$eval('[aria-label="Terminal actions"] > button', (buttons) =>
                buttons.map((b) => b.textContent?.trim()),
              ),
            ).toEqual([...engine.console.commands.map((command) => command.label), 'Exit'])
            if (engine.id === 'antigravity') {
              await page.focus('[aria-label="Terminal engine"] button:first-child')
              await page.keyboard.press('Tab')
              const distinction = (await page.evaluate(`(() => {
                const switcher = document.querySelector('[aria-label="Terminal engine"]')
                const active = switcher.querySelector('[aria-pressed="true"]')
                const focused = switcher.querySelector(':focus-visible')
                return {
                  same: active === focused,
                  selectedBorder: getComputedStyle(active).borderColor,
                  focusBorder: getComputedStyle(focused).borderColor,
                  focusOutline: getComputedStyle(focused).outlineStyle,
                  focusColor: getComputedStyle(focused).outlineColor,
                }
              })()`)) as {
                same: boolean
                selectedBorder: string
                focusBorder: string
                focusOutline: string
                focusColor: string
              }
              expect(distinction.same).toBe(false)
              expect(distinction.focusOutline).toBe('dashed')
              expect(distinction.focusColor).not.toBe(distinction.selectedBorder)
              expect(distinction.focusBorder).not.toBe(distinction.selectedBorder)
            }
          }
          if (artifacts && engine.id === 'antigravity')
            await page.screenshot({ path: path.join(artifacts, `console-${engine.id}-${width}.png`), fullPage: true })
        }
      }
      if (!baseline) {
        for (const width of [1440, 390]) {
          networkStarted = false
          networkPostAttempts = 0
          await page.setViewport({ width, height: 900 })
          await page.goto(origin + '/ui/')
          await page.waitForSelector('[aria-label="Network check"]')
          await page.click('[aria-label="Network check"]')
          await page.waitForFunction("document.querySelector('dialog')?.textContent?.includes('Not checked')")
          expect(await page.$$eval('dialog section', (groups) => groups.length)).toBe(engines.length)
          for (const engine of engines) {
            expect(await page.$eval(`#network-${engine.id}`, (el) => el.textContent)).toBe(engine.displayName)
          }
          expect(await page.$$eval('dialog i[data-network-status="idle"].fa-circle', (icons) => icons.length)).toBe(
            engines.length * 4,
          )
          expect(await page.$$eval('dialog section p', (labels) => labels.length)).toBe(0)
          const columns = await page.$$eval('dialog section', (groups) =>
            groups.map((el) => el.getBoundingClientRect().top),
          )
          expect(
            width >= 720 ? new Set(columns).size === 1 : columns.every((top, i) => i === 0 || top > columns[i - 1]!),
          ).toBe(true)
          expect(
            await page.$$eval('dialog [data-network-row] button', (rows) =>
              rows.every(
                (el) =>
                  el.children.length === 2 &&
                  !el.textContent?.includes('https://') &&
                  !el.textContent?.trim().endsWith('/') &&
                  el.getBoundingClientRect().height <= 30,
              ),
            ),
          ).toBe(true)
          if (width === 1440) expect(await page.$eval('dialog', (el) => el.scrollHeight <= el.clientHeight)).toBe(true)
          await page.evaluate(
            "[...document.querySelectorAll('dialog button')].find(b => !b.form && b.textContent.trim() === 'Check').click()",
          )
          await page.waitForFunction("document.querySelector('dialog')?.textContent?.includes('Retry')")
          expect(networkStarted).toBe(false)
          await page.evaluate(
            "[...document.querySelectorAll('dialog button')].find(b => b.textContent.trim() === 'Retry').click()",
          )
          await page.waitForFunction("document.querySelector('dialog')?.textContent?.includes('Checking…')")
          expect(networkPostAttempts).toBe(2)
          expect(
            await page.evaluate(
              "[...document.querySelectorAll('dialog button')].find(b => b.textContent.includes('Checking…')).disabled",
            ),
          ).toBe(true)
          await page.waitForSelector('dialog i[data-network-status="unavailable"]')
          for (const engine of engines) {
            expect(
              await page.$eval(`#network-${engine.id}`, (el) =>
                el.closest('section')!.querySelector('[data-network-row]')!.getAttribute('data-network-row'),
              ),
            ).toBe(`${engine.id}-2`)
          }
          expect(
            await page.$$eval('dialog i[data-network-status="unavailable"].fa-xmark', (icons) => icons.length),
          ).toBe(engines.length * 4)
          for (const [index, stage] of ['DNS', 'TCP', 'TLS', 'HTTP'].entries()) {
            const selector = `dialog button[aria-describedby="${engines[0]!.id}-${index}-detail"]`
            await page.focus(selector)
            const tooltip = `#${engines[0]!.id}-${index}-detail`
            expect(await page.evaluate(`getComputedStyle(document.querySelector('${tooltip}')).display`)).toBe('block')
            expect(await page.$eval(tooltip, (el) => el.textContent)).toContain(`Full ${stage} error text`)
            expect(await page.$eval(tooltip, (el) => el.textContent)).toContain(
              ['ENOTFOUND', 'ECONNREFUSED', 'CERT_HAS_EXPIRED', 'ETIMEDOUT'][index],
            )
            expect(
              await page.$eval(tooltip, (el) => {
                const status = el
                  .closest('[data-network-row]')!
                  .querySelector('[data-network-status]')!
                  .getBoundingClientRect()
                const box = el.getBoundingClientRect()
                return box.top >= status.bottom || box.bottom <= status.top
              }),
            ).toBe(true)
            await page.click(selector)
            expect(await page.$eval(selector, (el) => el.getAttribute('aria-expanded'))).toBe('true')
            // Details stay open while either the pointer or focus is still inside.
            await page.hover('[aria-label="Close network check"]')
            await page.focus('[aria-label="Close network check"]')
            await page.waitForSelector(tooltip, { hidden: true, timeout: 2_000 })
            expect(await page.$eval(selector, (el) => el.getAttribute('aria-expanded'))).toBe('false')
          }
          await page.hover('dialog button[aria-describedby]')
          expect(await page.evaluate("getComputedStyle(document.querySelector('dialog [role=tooltip]')).display")).toBe(
            'block',
          )
          expect(await page.evaluate('document.documentElement.scrollWidth <= innerWidth')).toBe(true)
          await page.evaluate(
            "[...document.querySelectorAll('dialog button:not(:disabled), dialog summary')].at(-1).focus()",
          )
          await page.keyboard.press('Tab')
          expect(await page.evaluate("document.activeElement.getAttribute('aria-label')")).toBe('Close network check')
          await page.keyboard.down('Shift')
          await page.keyboard.press('Tab')
          await page.keyboard.up('Shift')
          expect(await page.evaluate('document.activeElement.textContent.trim()')).toBe('Check')
          for (let i = 0; i < 25; i++) {
            await page.keyboard.press('Tab')
            expect(await page.evaluate("document.querySelector('dialog').contains(document.activeElement)")).toBe(true)
          }
          if (artifacts) await page.screenshot({ path: path.join(artifacts, `network-${width}.png`) })
          const address = `dialog button[aria-describedby="${engines[0]!.id}-0-detail"]`
          await page.focus(address)
          await page.waitForSelector(address + '[aria-expanded="true"]', { timeout: 2_000 })
          await page.keyboard.press('Escape')
          await page.waitForSelector(address + '[aria-expanded="false"]', { timeout: 2_000 })
          expect(await page.evaluate("document.activeElement.closest('dialog')?.open")).toBe(true)
          await page.keyboard.press('Escape')
          await page.waitForFunction("!document.querySelector('dialog')")
          expect(await page.evaluate("document.activeElement.getAttribute('aria-label')")).toBe('Network check')
        }
        await page.goto(origin + '/ui/')
        await page.waitForSelector('[role=switch]')
        await page.focus('[aria-label="Enable Claude"]')
        await page.keyboard.press('Space')
        await page.waitForFunction(
          'document.querySelector(\'[aria-label="Enable Claude"]\')?.getAttribute("aria-checked") === "false"',
        )
        expect(engineEnabled('claude')).toBe(false)
        await page.click('[aria-label="Enable Antigravity"]')
        await page.waitForFunction(
          'document.querySelector(\'[aria-label="Enable Antigravity"]\')?.getAttribute("aria-checked") === "false"',
        )
        await page.click('[aria-label="Enable ChatGPT"]')
        await page.waitForFunction(
          'document.body.textContent.includes("at least one runnable engine must remain enabled")',
        )
        expect(engineEnabled('codex')).toBe(true)
        await page.goto(origin + '/ui/console')
        await page.waitForSelector('[aria-label="Terminal engine"]')
        expect(
          await page.$$eval('[aria-label="Terminal engine"] button', (buttons) =>
            buttons.map((b) => b.textContent?.trim()),
          ),
        ).toEqual(['ChatGPT'])
        settings.value = JSON.stringify(Object.fromEntries(engines.map((e) => [e.id, true])))
        await page.goto(origin + '/ui/')
        await page.waitForSelector('[data-engine-card="antigravity"] [data-engine-sign-in]')
        await page.click('[data-engine-card="antigravity"] [data-engine-sign-in]')
        await page.waitForFunction(
          'document.querySelector(\'[aria-label="Terminal engine"] button[aria-pressed="true"]\')?.textContent?.trim() === "Antigravity"',
        )
        for (const state of ['missing', 'error', 'signed-in'] as const) {
          missing = state === 'missing'
          failed = state === 'error'
          signedIn = state === 'signed-in'
          await page.goto(origin + '/ui/')
          await page.waitForSelector('[data-engine-card]')
          const needle = missing ? 'CLI is not installed' : failed ? 'Unknown' : 'Signed in'
          await page.waitForFunction(
            `document.querySelector('[data-engine-card="claude"]')?.textContent?.includes(${JSON.stringify(needle)})`,
          )
          if (missing) {
            expect(
              await page.$$eval('[data-engine-sign-in]', (buttons) =>
                buttons.every((b) => (b as unknown as { disabled: boolean }).disabled),
              ),
            ).toBe(true)
            for (const engine of engines) {
              const text = await page.$eval(`[data-engine-card="${engine.id}"]`, (card) => card.textContent ?? '')
              expect(text.split('CLI is not installed')).toHaveLength(2)
              expect(text).not.toContain('Limits request failed')
            }
          }
          if (signedIn) {
            // Signed-in cards swap Sign in for Sign out in the same slot: rows stay aligned.
            expect(await page.$$eval('[data-engine-sign-out]', (buttons) => buttons.length)).toBe(2)
            for (const engine of engines) {
              expect(
                await page.$$eval(`[data-engine-card="${engine.id}"] [role=progressbar]`, (bars) =>
                  bars.map((bar) => bar.getAttribute('aria-valuenow')),
                ),
              ).toEqual(engine.id === 'antigravity' ? [] : ['45', '25'])
            }
            const tops = await page.$$eval('[data-engine-card]', (cards) =>
              cards.map((card) => {
                const button = card.querySelector('[data-engine-sign-in],[data-engine-sign-out]')!
                // Collapsed metadata has no layout box; compare the visible account slot.
                return Math.round(button.getBoundingClientRect().top - card.getBoundingClientRect().top)
              }),
            )
            expect(new Set(tops).size).toBe(1)
          }
          if (artifacts)
            await page.screenshot({ path: path.join(artifacts, `dashboard-${state}-390.png`), fullPage: true })
          if (missing) {
            await page.goto(origin + '/ui/console')
            await page.waitForSelector('[aria-label="Terminal actions"] > button')
            expect(
              await page.$$eval('[aria-label="Terminal actions"] > button', (buttons) =>
                buttons.map((button) => ({
                  label: button.textContent?.trim(),
                  disabled: (button as unknown as { disabled: boolean }).disabled,
                })),
              ),
            ).toEqual(
              engines[0]!.console.commands
                .map((command) => ({ label: command.label, disabled: true }))
                .concat({ label: 'Exit', disabled: false }),
            )
          }
        }
      }
      expect(errors).toEqual([])
    } finally {
      await browser.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  },
  90_000,
)
