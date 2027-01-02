/** What the recognizer writes over silence, and nobody dictates. */
const CREDITS = /субтитры (?:сделал|создавал) dimatorzok\.?/gi
/** What it answers instead of words. Within a dictation they are the person's own. */
const NOTHING_HEARD = new Set([
  'продолжение следует', 'звук не обнаружен', 'речь не распознана', 'ничего не распознано',
  'no speech detected', 'speech not recognized',
])

export function dictated(text: string): string {
  const words = text.replace(CREDITS, '').trim()
  return NOTHING_HEARD.has(words.toLowerCase().replace(/[\s.…!]+$/, '')) ? '' : words
}
