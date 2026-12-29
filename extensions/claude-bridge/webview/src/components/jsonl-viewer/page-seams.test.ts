// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { closeSeams } from './page-seams'

afterEach(() => { vi.restoreAllMocks() })

/** Pages of one row each: [top and bottom of the page, of its rows, of the row]. */
function draw(...pages: { box: number[]; rows?: number[]; row?: number[]; reserved?: boolean }[]) {
  const boxes = new Map<Element, number[]>()
  const root = document.createElement('div')
  for (const { box, rows, row, reserved } of pages) {
    const page = document.createElement('div')
    root.append(page)
    boxes.set(page, box)
    if (reserved) page.style.contain = 'strict'
    if (!rows || !row) continue
    page.dataset.loaded = 'yes'
    const inner = page.appendChild(document.createElement('div'))
    boxes.set(inner, rows)
    boxes.set(inner.appendChild(document.createElement('div')), row)
  }
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const [top, bottom] = boxes.get(this)!
    return { top, bottom } as DOMRect
  })
  return { root, margins: () => [...root.children].map((page) => (page.firstElementChild as HTMLElement | null)?.style).map((style) => style && [style.marginTop, style.marginBottom]) }
}

it('takes the space two pages share out of the one that holds its margins inside', () => {
  const { root, margins } = draw(
    { box: [0, 100], rows: [12, 100], row: [12, 100] },
    { box: [112, 400], rows: [112, 400], row: [120, 388], reserved: true },
    { box: [412, 500], rows: [412, 500], row: [412, 500] },
  )
  closeSeams(root)
  // 8 of the 12 px above are its own, and all 12 below.
  expect(margins()).toEqual([['', ''], ['-8px', '-12px'], ['', '']])
})

it('leaves a page beside a reserved one alone, and gives the margins back once the page has its height', () => {
  const { root, margins } = draw({ box: [0, 100], reserved: true }, { box: [100, 400], rows: [100, 400], row: [112, 388], reserved: true })
  closeSeams(root)
  expect(margins()[1]).toEqual(['0px', ''])
  const page = root.children[1] as HTMLElement
  page.style.contain = ''
  closeSeams(root)
  expect(margins()[1]).toEqual(['', ''])
})