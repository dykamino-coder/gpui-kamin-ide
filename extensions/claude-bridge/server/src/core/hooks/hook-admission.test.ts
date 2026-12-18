import { testDirectorySync } from '../../../test-support/test-directory.mts'
import { describe, expect, it } from 'vitest'
import { selectEngineHooks, hookCapability } from './hook-capabilities'
import { clearSession, listSession, registerSessionHooks } from './registry'
import { CLI_HOOK_EVENTS, BRIDGE_HOOK_EVENTS, type HookSettings } from './types'
import { dispatchHook } from './dispatcher'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { mergeClientHooks } from './source-merger'

describe('hook admission is independent from tool authorization', () => {
  for (const engine of ['claude', 'codex', 'antigravity'] as const) {
    it(`${engine}: isolates an unreadable settings file without losing a healthy plugin or its source`, () => {
      const root = testDirectorySync(path.join(os.tmpdir(), 'hook-admission-'))
      try {
        const settings = path.join(root, 'settings.json')
        const plugins = path.join(root, 'plugins.json')
        fs.writeFileSync(settings, '{broken')
        fs.writeFileSync(
          plugins,
          JSON.stringify([
            {
              id: 'healthy@local',
              sourceRoot: root,
              hooks: { BridgeReconnect: [{ hooks: [{ type: 'command', command: 'true' }] }] },
            },
          ]),
        )
        const merged = mergeClientHooks(undefined, [settings], plugins)
        const selected = selectEngineHooks(engine, merged.hooks, (m) => merged.sourceByMatcher.get(m)!)
        expect(selected.notices).toEqual([
          expect.objectContaining({
            source: { kind: 'user', client: true },
            reason: expect.stringContaining(settings),
          }),
        ])
        expect(selected.hooks.PreToolUse?.[0]?.hooks[0]).toBeDefined()
        expect(selected.sourceByMatcher.get(selected.hooks.BridgeReconnect![0]!)).toMatchObject({
          kind: 'plugin',
          pluginId: 'healthy@local',
        })
      } finally {
        fs.rmSync(root, { recursive: true, force: true })
      }
    })
    for (const bad of [null, { type: 'command', command: '' }, { type: 'command', command: 'ok', if: 42 }]) {
      it(`${engine}: isolates a malformed handler while retaining its protective declaration`, async () => {
        const settings = {
          PreToolUse: [{ matcher: 'Write', hooks: [bad] }],
          BridgeReconnect: [{ hooks: [{ type: 'command', command: 'ok' }] }],
        } as unknown as HookSettings
        const selected = selectEngineHooks(engine, settings, { kind: 'user', client: true })
        expect(selected.notices).toHaveLength(1)
        registerSessionHooks('admission', selected.hooks, (m) => selected.sourceByMatcher.get(m)!)
        expect(listSession('admission').find((h) => h.event === 'PreToolUse')).toMatchObject({
          matcher: 'Write',
          blockedReason: expect.any(String),
        })
        expect(listSession('admission').some((h) => h.event === 'BridgeReconnect')).toBe(true)
        const guard = listSession('admission').find((h) => h.event === 'PreToolUse')!
        expect(
          await dispatchHook(
            'admission',
            guard.id,
            { hook_event_name: 'PreToolUse', session_id: 'admission', tool_name: 'Write' },
            null,
          ),
        ).toMatchObject({ exitCode: 2, outcome: 'error', stderr: guard.blockedReason })
        clearSession('admission')
      })
    }
    for (const event of [...CLI_HOOK_EVENTS, ...BRIDGE_HOOK_EVENTS]) {
      it(`${engine}/${event}: malformed groups never reject a chat`, () => {
        expect(() =>
          selectEngineHooks(
            engine,
            {
              [event]: [null, { hooks: 'invalid' }, { hooks: [{ type: 'command', command: 'ok' }] }],
            } as unknown as HookSettings,
            { kind: 'user', client: true },
          ),
        ).not.toThrow()
      })
    }
    it(`${engine}: does not advertise Bridge producers which do not exist`, () => {
      expect(hookCapability(engine, 'MicAudioDetected').mode).toBe('unavailable')
      expect(hookCapability(engine, 'AutoUpdateAvailable').mode).toBe('unavailable')
    })
  }
  it('retains the server executor for a server-local Claude BridgeReconnect', () => {
    const selected = selectEngineHooks(
      'claude',
      { BridgeReconnect: [{ matcher: '*', hooks: [{ type: 'command', command: 'true', host: 'server' }] }] },
      { kind: 'user' },
    )
    expect(selected.notices).toEqual([])
    expect(selected.hooks.BridgeReconnect).toHaveLength(1)
  })
})
