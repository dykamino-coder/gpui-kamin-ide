// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
const f = vi.hoisted(() => ({ respond: vi.fn() }))
vi.mock('../../hooks/useBridge', () => ({ useBridge: () => ({ respondMcpElicitation: f.respond }) }))
vi.mock('../../signals/widgets', () => ({ settleQuestion: vi.fn() }))
import { McpElicitationWidget } from './McpElicitationWidget'
import { schemaAnswer, schemaDefault, schemaField } from './schema-answer'

// The form an MCP 2025-11-25 server may ask for, once this client declares
// elicitation: titled single-select, legacy enumNames, and multi-select
// answered as an array.

afterEach(() => { render(null, document.body); f.respond.mockReset() })

const schema = {
  type: 'object',
  properties: {
    colour: { type: 'string', title: 'Colour', oneOf: [{ const: '#f00', title: 'Red' }, { const: '#0f0', title: 'Green' }] },
    size: { type: 'string', enum: ['s', 'l'], enumNames: ['Small', 'Large'] },
    tags: { type: 'array', title: 'Tags', items: { anyOf: [{ const: 'a', title: 'Alpha' }, { const: 'b', title: 'Beta' }] } },
    count: { type: 'integer' },
  },
}

describe('MCP elicitation schemas', () => {
  it('reads titled, legacy and multi-select enums', () => {
    expect(schemaField('colour', schema.properties.colour)).toEqual({ label: 'Colour', type: 'enum', options: [{ value: '#f00', label: 'Red' }, { value: '#0f0', label: 'Green' }] })
    expect(schemaField('size', schema.properties.size).options).toEqual([{ value: 's', label: 'Small' }, { value: 'l', label: 'Large' }])
    expect(schemaField('tags', schema.properties.tags)).toMatchObject({ type: 'multi', options: [{ value: 'a', label: 'Alpha' }, { value: 'b', label: 'Beta' }] })
    expect(schemaAnswer(schema.properties, { colour: '#0f0', tags: '["b"]', count: '3' })).toEqual({ colour: '#0f0', tags: ['b'], count: 3 })
  })

  it('shows titles and answers a multi-select as an array', () => {
    act(() => render(<McpElicitationWidget data={{ requestId: 'r', serverName: 'fixture', message: 'Pick', requestedSchema: schema }} />, document.body))
    const text = document.body.textContent ?? ''
    expect(text).toContain('Red')
    expect(text).toContain('Large')
    const boxes = [...document.body.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')]
    expect(boxes).toHaveLength(2)
    act(() => boxes[1]!.click())
    act(() => [...document.body.querySelectorAll('button')].find((b) => b.textContent === 'Submit')!.click())
    expect(f.respond).toHaveBeenCalledWith('r', { action: 'accept', content: expect.objectContaining({ tags: ['b'] }) })
  })

  it('starts every field at its schema default and answers it untouched', () => {
    const defaults = {
      type: 'object',
      properties: {
        name: { type: 'string', default: 'Ada' },
        size: { type: 'string', enum: ['s', 'm'], default: 'm' },
        count: { type: 'integer', default: 2 },
        ok: { type: 'boolean', default: true },
        tags: { type: 'array', items: { enum: ['a', 'b'] }, default: ['b'] },
        free: { type: 'string' },
      },
    }
    expect(schemaDefault(defaults.properties.tags)).toBe('["b"]')
    expect(schemaDefault(defaults.properties.free)).toBe('')
    act(() => render(<McpElicitationWidget data={{ requestId: 'd', serverName: 'fixture', message: 'Defaults', requestedSchema: defaults }} />, document.body))
    expect(document.body.querySelector<HTMLInputElement>('input[type="text"]')!.value).toBe('Ada')
    expect([...document.body.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].map((box) => box.checked)).toEqual([false, true])
    act(() => [...document.body.querySelectorAll('button')].find((b) => b.textContent === 'Submit')!.click())
    expect(f.respond).toHaveBeenCalledWith('d', { action: 'accept', content: { name: 'Ada', size: 'm', count: 2, ok: true, tags: ['b'], free: '' } })
  })
})
