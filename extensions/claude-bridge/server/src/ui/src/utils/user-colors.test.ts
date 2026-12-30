// The series colour is both the avatar ground and the ink on chart callouts.
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { userColor } from './user-colors'

const css = readFileSync(new URL('../assets/styles/variables.css', import.meta.url), 'utf8')
const [dark, light] = css.split("[data-theme='light'] {")
function luminance(rgb: number[]) {
  const [r, g, b] = rgb.map((value) => {
    const v = Math.round(value) / 255
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b! + 0.05
}
function mix(a: number[], b: number[], percent: number) {
  return a.map((v, i) => (v * percent + b[i]! * (100 - percent)) / 100)
}

it.each([dark!, light!])('keeps all user colours legible on this palette', (palette) => {
  const rgb = (token: string) => {
    const value = palette.split('--' + token + ': #')[1]?.slice(0, 6)
    if (!value) throw new Error('No sRGB token for ' + token)
    return [0, 2, 4].map((i) => parseInt(value.slice(i, i + 2), 16))
  }
  const grounds = ['bg-secondary', 'bg-elevated', 'pill-ink'].map((name) => luminance(rgb(name)))
  const text = rgb('text-primary')
  const colors = new Set<string>()
  let minimum = Infinity
  for (let i = 0; i < 4096 && colors.size < 360; i++) {
    const color = userColor(String(i))
    if (colors.has(color)) continue
    colors.add(color)
    const names = Array.from(color.matchAll(/var\(--([\w-]+)\)/g), (m) => m[1]!)
    const weights = Array.from(color.matchAll(/(\d+)%/g), (m) => Number(m[1]))
    expect(names[2]).toBe('text-primary')
    const tone = mix(rgb(names[0]!), rgb(names[1]!), weights[0]!)
    const user = luminance(mix(tone, text, weights[1]!))
    for (const g of grounds) minimum = Math.min(minimum, Math.max(user, g) / Math.min(user, g))
  }
  expect(colors.size).toBe(360)
  expect(minimum).toBeGreaterThanOrEqual(4.5)
})
