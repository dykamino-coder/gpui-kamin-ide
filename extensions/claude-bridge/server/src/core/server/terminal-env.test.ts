import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import tls from 'node:tls'
import { describe, expect, it } from 'vitest'
import { terminalEnv } from './terminal-env'
import { launchEngineCommand } from '../engine/admin-commands'
import { defaultCodexHome } from '../codex/codex-home'
import { engineDescriptor } from '../engine/engines'
import { setSharedInterception } from '../network/shared-interception'
import { ENGINE_CAPABILITIES } from '@kamin/bridge-contracts/engine-capabilities'

describe('admin terminal CODEX_HOME', () => {
  it('overrides inherited personal CODEX_HOME with the Bridge default without changing the shell HOME', () => {
    const base = { HOME: '/home/bridge', CODEX_HOME: '/personal/codex', CLAUDECODE: '1', CLAUDE_CODE_SESSION: 'nested' }
    const env = terminalEnv(base)
    expect(env.CODEX_HOME).toBe(defaultCodexHome(base))
    expect(env.CODEX_HOME).not.toBe(base.CODEX_HOME)
    expect(env.HOME).toBe('/home/bridge')
    expect(env).not.toHaveProperty('CLAUDECODE')
    expect(env).not.toHaveProperty('CLAUDE_CODE_SESSION')
    expect(base.CODEX_HOME).toBe('/personal/codex')
  })
  it('uses the container account after #848 and an explicit runtime home', () => {
    const base = { BRIDGE_CODEX_HOME: '/home/bridge/.codex', CODEX_HOME: '/wrong', BRIDGE_CONTAINER: '1' }
    expect(terminalEnv(base).CODEX_HOME).toBe('/home/bridge/.codex')
    expect(terminalEnv(base, '/bridge/runtime-home').CODEX_HOME).toBe('/bridge/runtime-home')
  })
})

describe('admin terminal behind the shared Bridge proxy', () => {
  it('lets every CLI trust the proxy the terminal sends it through', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-terminal-ca-'))
    const authority = tls.rootCertificates[0]!
    const caCertPath = path.join(root, 'ca.pem')
    fs.writeFileSync(caCertPath, authority)
    setSharedInterception({ port: 45_999, caCertPath })
    try {
      const env = terminalEnv({ HOME: root, CLAUDE_CONFIG_DIR: root }, '/c', () => {})
      expect(env.HTTPS_PROXY).toBe('http://127.0.0.1:45999')
      for (const { network } of Object.values(ENGINE_CAPABILITIES)) {
        const trusted = env[network.caEnv[0]!]
        expect(trusted, network.caEnv[0]).toBeDefined()
        expect(fs.readFileSync(trusted!, 'utf8')).toContain(authority.trim())
      }
    } finally {
      setSharedInterception(undefined)
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('admin terminal Antigravity sign-in', () => {
  const none = () => {}
  it('signs the shared server home in, not the shell HOME', async () => {
    const env = terminalEnv({ HOME: '/home/bridge', BRIDGE_ANTIGRAVITY_HOME: '/home/bridge/.antigravity' }, '/c', none)
    expect(env.BRIDGE_ANTIGRAVITY_HOME).toBe('/home/bridge/.antigravity')
    expect(env.HOME).toBe('/home/bridge')
    const engine = engineDescriptor('antigravity')
    const launch = await engine.terminal[engine.loginCommand!]!()
    const command = launch.args.at(-1)!
    expect(command).toContain('HOME="$BRIDGE_ANTIGRAVITY_HOME"')
    expect(command).toContain('ANTIGRAVITY_APP_DATA_DIR="$BRIDGE_ANTIGRAVITY_HOME/.gemini/antigravity-cli"')
    expect(command).toMatch(
      /AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1 AGY_CLI_DISABLE_AUTO_UPDATE=true "\$\{BRIDGE_AGY_CLI:-agy\}" login --no-browser$/,
    )
  })
  it.each([
    ['login', 'login --no-browser'],
    ['status', 'login --status'],
    ['logout', 'logout'],
  ] as const)('uses the native %s command without typing into the TUI', async (action, args) => {
    const engine = engineDescriptor('antigravity')
    const launch = await engine.terminal[action]!()
    expect(launch.args.at(-1)?.endsWith(' ' + args)).toBe(true)
    expect(launch.typeWhenReady).toBeUndefined()
  })
  it.skipIf(process.platform === 'win32')(
    'runs the pinned agy from the console when PATH finds a self-updated one first',
    async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-agy-pinned-'))
      try {
        // As in the container: agy's updater put a newer agy first on PATH.
        const updated = path.join(root, 'home', '.antigravity', 'bin')
        const pinned = path.join(root, 'usr-local-bin')
        for (const [dir, version] of [
          [updated, '1.5.21'],
          [pinned, '1.5.20'],
        ] as const) {
          fs.mkdirSync(dir, { recursive: true })
          fs.writeFileSync(path.join(dir, 'agy'), `#!/bin/sh\necho ${version}\n`, { mode: 0o755 })
        }
        const engine = engineDescriptor('antigravity')
        const launch = await engine.terminal.interactive!()
        const run = (extra: Record<string, string>) =>
          execFileSync(launch.file, launch.args, {
            env: terminalEnv(
              { HOME: root, PATH: `${updated}:${pinned}:/usr/bin:/bin`, BRIDGE_ANTIGRAVITY_HOME: root, ...extra },
              '/c',
              none,
            ),
            encoding: 'utf8',
          }).trim()
        expect(run({ BRIDGE_AGY_CLI: path.join(pinned, 'agy') })).toBe('1.5.20')
        // Without a pinned path the console keeps PATH's agy, as before.
        expect(run({})).toBe('1.5.21')
      } finally {
        fs.rmSync(root, { recursive: true, force: true })
      }
    },
  )
  it.skipIf(process.platform === 'win32')('runs agy in the shared home from the dashboard console', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-agy-login-'))
    try {
      const bin = path.join(root, 'bin')
      fs.mkdirSync(bin)
      // Fake agy: reports the environment it was started with.
      fs.writeFileSync(
        path.join(bin, 'agy'),
        '#!/bin/sh\necho "$HOME|$ANTIGRAVITY_APP_DATA_DIR|$AGY_CLI_FORCE_FILE_TOKEN_STORAGE|$AGY_CLI_DISABLE_AUTO_UPDATE"\n',
        { mode: 0o755 },
      )
      const home = path.join(root, 'antigravity')
      const env = terminalEnv(
        { HOME: path.join(root, 'shell-home'), PATH: `${bin}:/usr/bin:/bin`, BRIDGE_ANTIGRAVITY_HOME: home },
        '/c',
        none,
      )
      const engine = engineDescriptor('antigravity')
      const launch = await engine.terminal[engine.loginCommand!]!()
      const out = execFileSync(launch.file, launch.args, { env, encoding: 'utf8' })
      const app = path.join(home, '.gemini', 'antigravity-cli')
      expect(out.trim()).toBe(`${home}|${app}|1|true`)
      expect(fs.statSync(app).isDirectory()).toBe(true)
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('admin terminal codex network env', () => {
  const dashboardCa = (env: Record<string, string>) => {
    env.NODE_EXTRA_CA_CERTS = '/data/certs/corp.pem'
  }
  const none = () => {}

  it('passes the dashboard CA to codex as CODEX_CA_CERTIFICATE', () => {
    const env = terminalEnv({ HOME: '/home/bridge' }, '/codex', dashboardCa)
    expect(env.NODE_EXTRA_CA_CERTS).toBe('/data/certs/corp.pem')
    expect(env.CODEX_CA_CERTIFICATE).toBe('/data/certs/corp.pem')
  })
  it('passes the dashboard CA to agy as AGY_CA_CERT, as the Bridge agy processes get it', () => {
    const env = terminalEnv({ HOME: '/home/bridge' }, '/codex', dashboardCa)
    expect(env.AGY_CA_CERT).toBe('/data/certs/corp.pem')
  })
  it.skipIf(process.platform === 'win32')(
    'the Antigravity console commands inherit the dashboard CA and proxy',
    async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-agy-ca-'))
      try {
        const bin = path.join(root, 'bin')
        fs.mkdirSync(bin)
        fs.writeFileSync(path.join(bin, 'agy'), '#!/bin/sh\necho "$AGY_CA_CERT|$HTTPS_PROXY"\n', { mode: 0o755 })
        const env = terminalEnv(
          { HOME: root, PATH: `${bin}:/usr/bin:/bin`, BRIDGE_ANTIGRAVITY_HOME: path.join(root, 'agy') },
          '/c',
          (target) => {
            target.NODE_EXTRA_CA_CERTS = '/data/certs/corp.pem'
            target.HTTPS_PROXY = 'http://proxy:3128'
          },
        )
        for (const command of ['interactive', 'resume', 'login', 'models', 'usage', 'status']) {
          const launch = await launchEngineCommand('antigravity', command)
          const output = execFileSync(launch.file, launch.args, { env: launch.env ?? env, encoding: 'utf8' })
          expect(output.trim(), command).toBe('/data/certs/corp.pem|http://proxy:3128')
        }
      } finally {
        fs.rmSync(root, { recursive: true, force: true })
      }
    },
  )
  it('keeps an explicit CODEX_CA_CERTIFICATE', () => {
    const env = terminalEnv({ CODEX_CA_CERTIFICATE: '/own/ca.pem' }, '/codex', dashboardCa)
    expect(env.CODEX_CA_CERTIFICATE).toBe('/own/ca.pem')
  })
  it('adds no CODEX_CA_CERTIFICATE without a CA', () => {
    expect(terminalEnv({ HOME: '/home/bridge' }, '/codex', none)).not.toHaveProperty('CODEX_CA_CERTIFICATE')
  })
  it('gives inherited proxies the loopback bypass', () => {
    const env = terminalEnv({ ALL_PROXY: 'http://proxy:3128', NO_PROXY: 'corp.internal' }, '/codex', none)
    expect(env.NO_PROXY).toBe('corp.internal,127.0.0.1,localhost,::1')
    expect(env.no_proxy).toBe(env.NO_PROXY)
    expect(terminalEnv({ HOME: '/h' }, '/codex', none)).not.toHaveProperty('NO_PROXY')
  })
})
