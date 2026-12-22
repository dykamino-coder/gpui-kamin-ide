// @vitest-environment jsdom
import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { CUSTOMIZE_VIEW_IDS } from '../../../../extension/src/customize-views'
import { sectionFromPageUrl } from './CustomizeContentPanel'
import { SECTIONS } from './sections'

// The browser version draws its Customize menu from SECTIONS. In KaminIDE every
// section is a page of its own, declared in the extension's manifest and
// registered at activation: a section missing there cannot be opened in the app.

const manifest = JSON.parse(
  fs.readFileSync(path.resolve(import.meta.dirname, '../../../../../../builtin-extensions/claude-bridge/package.json'), 'utf8'),
) as { contributes: { views: { claudeBridgeCustomize: Array<{ id: string; name: string }> } } }
const contributed = manifest.contributes.views.claudeBridgeCustomize

it('the app declares every Customize section of the browser version, and no other', () => {
  const sectionOf = (id: string) => {
    window.history.replaceState(null, '', `/${id}`)
    return sectionFromPageUrl()
  }
  expect(contributed.map(view => ({ panel: sectionOf(view.id), label: view.name })))
    .toEqual(SECTIONS.map(section => ({ panel: section.panel, label: section.label })))
})

it('the extension registers every page its manifest declares', () => {
  expect(CUSTOMIZE_VIEW_IDS).toEqual(contributed.map(view => view.id))
})
