import { expect, it } from 'vitest'
import { DisplayGap } from './display-gap'

function gap() {
  const sent: string[] = []
  const g = new DisplayGap((id, showing) => sent.push(`${id}:${String(showing)}`))
  return { g, sent }
}

it('starts every activation with a false, then reports what the chat shows', () => {
  const { g, sent } = gap()
  g.activated('a')
  g.changed('a', false)
  g.changed('a', true)
  expect(sent).toEqual(['a:false', 'a:true'])
})

// Live 18.12 on 1.0.182: A shown, click B whose chat never painted, click back
// to A. The chat still showed A, so only a true was sent and the switch cover
// never saw its false: "This chat didn't open" over the open chat.
it('switching back to the chat still on screen still sends the false before its true', () => {
  const { g, sent } = gap()
  g.activated('a')
  g.changed('a', true)
  g.activated('b')
  g.changed('b', false)
  g.activated('a')
  g.changed('a', true)
  expect(sent).toEqual(['a:false', 'a:true', 'b:false', 'a:false', 'a:true'])
})

it('a repeated activation of the active session (Retry) sends the pair again', () => {
  const { g, sent } = gap()
  g.activated('a')
  g.changed('a', true)
  g.activated('a')
  g.changed('a', true)
  expect(sent).toEqual(['a:false', 'a:true', 'a:false', 'a:true'])
})

it('does not repeat an unchanged report between activations', () => {
  const { g, sent } = gap()
  g.activated('a')
  g.changed('a', true)
  g.changed('a', true)
  expect(sent).toEqual(['a:false', 'a:true'])
})
