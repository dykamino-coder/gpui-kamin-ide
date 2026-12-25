import { describe, expect, it, vi } from 'vitest'
import {
  buildPatchedCatalog,
  isCatalogLockedDown,
  parseCatalogOutput,
  patchModelCatalog,
  validateCatalog,
} from './model-catalog'

// Shape of `codex debug models --bundled` (0.160.1), trimmed to the fields that matter.
const bundled = {
  models: [
    {
      slug: 'gpt-6-sol',
      apply_patch_tool_type: 'freeform',
      shell_type: 'unified_exec',
      experimental_supported_tools: ['send_user_message_async', 'clock'],
      multi_agent_version: 'v2',
      tool_mode: 'code_mode_only',
    },
    {
      slug: 'gpt-5.5',
      apply_patch_tool_type: 'freeform',
      shell_type: 'unified_exec',
      experimental_supported_tools: [],
      multi_agent_version: null,
    },
  ],
}

describe('model catalog', () => {
  it('keeps native turn efforts and excludes the separate persistent runtime', () => {
    const levels = [{ effort: 'max' }, { effort: 'ultra' }, { effort: 'persistent' }]
    const model = { slug: 'gpt-6.3-astra', supported_reasoning_levels: levels }
    const patched = patchModelCatalog({ models: [model] })
    expect(patched.models[0]?.supported_reasoning_levels).toEqual([{ effort: 'max' }, { effort: 'ultra' }])
    expect(levels).toHaveLength(3)
  })

  it('parses CLI output with a BOM and WARNING lines', () => {
    const text = '﻿WARNING: proceeding, even though we could not create PATH aliases\r\n' + JSON.stringify(bundled)
    expect(parseCatalogOutput(text).models.map((m) => m.slug)).toEqual(['gpt-6-sol', 'gpt-5.5'])
  })

  it('removes every built-in tool selector from every model without mutating the input', () => {
    const before = structuredClone(bundled)
    const patched = patchModelCatalog(bundled)
    expect(bundled).toEqual(before)
    expect(isCatalogLockedDown(bundled)).toBe(false)
    expect(isCatalogLockedDown(patched)).toBe(true)
    for (const m of patched.models) {
      expect(m).toMatchObject({
        apply_patch_tool_type: null,
        shell_type: 'disabled',
        experimental_supported_tools: [],
        use_responses_lite: false,
        default_reasoning_summary: 'auto',
      })
    }
    // The subagent runtime is the model's capability; codex resolves an absent one.
    expect(patched.models.map((m) => m.multi_agent_version)).toEqual(['v2', null])
    expect(patched.models[0]!.tool_mode).toBe('code_mode_only')
  })

  it('rejects catalogs that are not catalogs', () => {
    expect(() => validateCatalog({})).toThrow('no models array')
    expect(() => validateCatalog({ models: [] })).toThrow('empty')
    expect(() => validateCatalog({ models: [{ slug: '' }] })).toThrow('without slug')
    expect(() => parseCatalogOutput('not json')).toThrow()
  })

  it('preserves distinct instruction variants and copies nested model metadata', () => {
    const instructions = 'You are Codex. '.repeat(8000)
    // Round-trip to match independently allocated strings from the CLI's JSON.
    const input = JSON.parse(
      JSON.stringify({
        models: Array.from({ length: 14 }, (_, index) => ({
          slug: `model-${index}`,
          base_instructions: instructions + (index % 2 ? 'variant' : ''),
          model_messages: { instructions_template: instructions, options: [null, true, 7] },
        })),
      }),
    )
    const patched = patchModelCatalog(input)
    expect(patched.models.map((model) => model.base_instructions)).toEqual(
      input.models.map((model: { base_instructions: string }) => model.base_instructions),
    )
    expect(patched.models[0]!.model_messages).toEqual(input.models[0].model_messages)
    expect(patched.models[0]!.model_messages).not.toBe(input.models[0].model_messages)
    ;(patched.models[0]!.model_messages as { options: unknown[] }).options.push('local')
    expect(input.models[0].model_messages.options).toEqual([null, true, 7])
    expect(isCatalogLockedDown(patched)).toBe(true)
  })

  it('builds from the pinned binary through the injected runner', async () => {
    const run = vi.fn(async () => JSON.stringify(bundled))
    const catalog = await buildPatchedCatalog(run)
    expect(run).toHaveBeenCalledWith(['debug', 'models', '--bundled'])
    expect(isCatalogLockedDown(catalog)).toBe(true)
  })
})
