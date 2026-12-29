// What an extension adds to menus, keys and languages, as the registry holds it.

/** One `contributes.menus` entry (B4). `menuId` is the slot, e.g.
 *  "commandPalette", "editor/context", "view/title". Exactly one of
 *  command/submenu is set. `group` drives ordering ("navigation@1"). */
export interface RegistryMenuItem {
  command?: string
  submenu?: string
  group?: string
  when?: string
  /** Alternate command shown when Alt is held. */
  alt?: string
}

/** One `contributes.keybindings` entry (B4). Platform-specific chords fall
 *  back to `key` when absent; the resolver picks by `process.platform`. */
export interface RegistryKeybinding {
  key: string
  mac?: string
  linux?: string
  win?: string
  command: string
  when?: string
  args?: unknown
}

/** One `contributes.submenus` entry (B4) — a named menu referenced by a
 *  menu item's `submenu`. */
export interface RegistrySubmenu {
  id: string
  label: string
  icon?: string
}

/** One `contributes.languages` entry — the ext/filename → language-id map the
 *  renderer feeds into Monaco so files like `.vue` resolve to their real id
 *  (and their LSP DocumentSelectors match) instead of falling back to plaintext. */
export interface RegistryLanguage {
  id: string
  extensions?: string[]
  filenames?: string[]
  aliases?: string[]
  firstLine?: string
}

/** One `contributes.grammars` entry — a TextMate grammar the renderer loads
 *  (via vscode-textmate) to tokenise/syntax-highlight a contributed language.
 *  `path` is absolute (resolved from the extension dir at parse time). */
export interface RegistryGrammar {
  scopeName: string
  language?: string
  path: string
  embeddedLanguages?: Record<string, string>
  injectTo?: string[]
}
