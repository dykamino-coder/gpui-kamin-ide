// The HTML of each Markdown construct in the chat and the skill viewers.
// Everything that comes from the text is escaped here: the result goes into
// innerHTML, and the model may only be echoing what somebody else wrote.
import hljs from 'highlight.js/lib/common'
import type { Tokens } from 'marked'

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

const H = 'color:var(--text-primary);'
export const STYLE = {
  paragraph: 'margin:4px 0;line-height:1.55;',
  rule: 'border:none;border-top:1px solid var(--bg-surface);margin:12px 0;',
  heading: [
    `font-size:var(--fs-xl);${H}margin:12px 0 6px;font-weight:700;`,
    `font-size:var(--fs-lg);${H}margin:12px 0 5px;font-weight:700;`,
    `font-size:var(--fs-md);${H}margin:10px 0 4px;font-weight:700;`,
    `font-size:var(--fs-sm);${H}margin:8px 0 2px;`,
    `font-size:var(--fs-sm);${H}margin:8px 0 2px;`,
    `font-size:var(--fs-sm);color:var(--text-secondary);margin:8px 0 2px;`,
  ],
} as const

const CODE_STYLE =
  'font-family:var(--font-mono);font-size:var(--fs-code);color:var(--markdown-inline-code);background:var(--bg-surface);padding:2px 10px;border-radius:var(--radius-xs);'

const COPY_BUTTON =
  '<button type="button" class="hljs-copy-btn" aria-label="Copy code" data-tooltip="Copy" style="width:26px;height:22px;display:inline-flex;align-items:center;justify-content:center;background:var(--bg-surface);color:var(--text-secondary);border:1px solid var(--bg-overlay);border-radius:var(--radius-xs);cursor:pointer;font-size:11px;padding:0;flex:none"><i class="fas fa-copy" style="pointer-events:none"></i></button>'

/** Only a named language is highlighted: an unlabelled block is often a log,
 *  and trying every grammar on it can block scrolling for a frame. */
function highlighted(code: string, lang: string): string {
  if (!lang || !hljs.getLanguage(lang)) return escapeHtml(code)
  try {
    return hljs.highlight(code, { language: lang, ignoreIllegals: true }).value
  } catch {
    return escapeHtml(code)
  }
}

/** The language is the first word after the fence; `c#`, `c++` and
 *  `objective-c` are words too. `growing`: more of the block is on its way, so
 *  it is highlighted once, when it is whole. */
export function codeHtml(text: string, info = '', growing = false): string {
  const lang = /^\S+/.exec(info.trim())?.[0].toLowerCase() ?? ''
  const code = text.replace(/\n+$/, '')
  // Without a name there is no bar: its copy button lies over the block's corner.
  const bar = lang
    ? 'justify-content:space-between;gap:8px;padding:4px 8px 4px 12px;border-bottom:1px solid var(--bg-surface);min-height:22px'
    : 'position:absolute;top:6px;right:8px'
  const header = `<div class="hljs-header" style="display:flex;align-items:center;${bar}"><span style="font-size:var(--fs-xs);color:var(--text-muted);font-family:monospace;text-transform:lowercase">${escapeHtml(lang)}</span>${COPY_BUTTON}</div>`
  return `<pre class="hljs-block" style="position:relative;background:var(--bg-mantle);overflow-x:auto;font-size:var(--fs-code);margin:8px 0;padding:0 0 10px;border-radius:var(--radius-sm);">${header}<code class="hljs" style="display:block;background:var(--bg-mantle);color:var(--text-primary);font-family:ui-monospace,'Cascadia Code',Menlo,Consolas,monospace;line-height:1.5;padding:8px 16px 0">${growing ? escapeHtml(code) : highlighted(code, lang)}</code></pre>`
}

const WEB = /^(?:https?:\/\/|mailto:)/i
const external = (href: string, label: string, style: string): string => {
  const url = escapeHtml(href)
  // `data-ext-link`: lib/external-links.ts opens it in the system browser.
  return `<a data-ext-link href="${url}" title="${url}" style="${style}cursor:pointer;">${label}</a>`
}

/** An address sealed in backticks is still an address: it opens, and looks like code. */
export function inlineCodeHtml(text: string): string {
  if (/^(?:https?:\/\/|www\.)\S+$/i.test(text))
    return external(/^www\./i.test(text) ? `https://${text}` : text, escapeHtml(text), `${CODE_STYLE}text-decoration:underline;`)
  return `<code style="${CODE_STYLE}">${escapeHtml(text)}</code>`
}

/** Opened by lib/external-links.ts in the editor of the chat's project. */
export function workspaceLinkHtml(location: string, label: string): string {
  return `<a href="#" data-workspace-location="${escapeHtml(location)}" class="workspace-location">${label}</a>`
}

/** A file of the project: a drive path, a local file URL or a relative path. */
function isFileLocation(href: string): boolean {
  if (/^(?:file:\/\/\/|\/)?[a-z]:[\\/]/i.test(href)) return true
  return !/^(?:[a-z][a-z\d+.-]*:|[\\/#?])/i.test(href)
}

/** `label` is HTML. An address of any other kind leads nowhere from the chat,
 *  so the reader sees the source as it was written. */
export function linkHtml(href: string, label: string, raw: string, workspaceLinks: boolean): string {
  const url = /^www\./i.test(href) ? `https://${href}` : href
  if (WEB.test(url)) return external(url, label, 'color:var(--markdown-link);text-decoration:underline;')
  if (!isFileLocation(href)) return escapeHtml(raw)
  return workspaceLinks ? workspaceLinkHtml(href, label) : `<span title="${escapeHtml(href)}">${label}</span>`
}

export function listHtml(list: Tokens.List, items: string, nested: boolean): string {
  const margin = nested ? '2px 0' : '6px 0'
  if (!list.ordered) return `<ul style="margin:${margin};padding-left:20px;">${items}</ul>`
  const start = typeof list.start === 'number' && list.start !== 1 ? ` start="${list.start}"` : ''
  return `<ol${start} style="margin:${margin};padding-left:24px;">${items}</ol>`
}

export function itemHtml(item: Tokens.ListItem, body: string): string {
  return `<li style="margin-top:2px;${item.task ? 'list-style:none;margin-left:-20px;' : ''}">${body}</li>`
}

export function checkboxHtml(checked: boolean): string {
  return `<input type="checkbox" disabled${checked ? ' checked' : ''} style="margin:0 7px 0 0;vertical-align:-2px;accent-color:var(--accent-primary)">`
}

export function cellHtml(cell: Tokens.TableCell, body: string): string {
  const align = cell.align ?? 'left'
  return cell.header
    ? `<th style="padding:10px 14px;background:var(--bg-surface);color:var(--text-primary);text-align:${align};font-weight:600;border-bottom:1px solid var(--bg-overlay);white-space:nowrap;">${body}</th>`
    : `<td style="padding:8px 14px;border-top:1px solid color-mix(in srgb, var(--bg-surface) 50%, transparent);text-align:${align};">${body}</td>`
}

export function tableHtml(header: string, rows: string[]): string {
  const body = rows
    .map((row, i) => `<tr style="background:${i % 2 ? 'color-mix(in srgb, var(--bg-surface) 35%, transparent)' : 'transparent'}">${row}</tr>`)
    .join('')
  return `<table style="border-collapse:separate;border-spacing:0;width:max-content;margin:8px 0;font-size:var(--fs-sm);background:var(--bg-mantle);border-radius:var(--radius-sm);"><thead><tr>${header}</tr></thead><tbody>${body}</tbody></table>`
}