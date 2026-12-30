// Theme values come from the same document as the preview, including a worn theme.
// Subscribe only when the palette or an active search can display these values.
import { useLayoutEffect, useState } from 'preact/hooks'
import styles from './DesignPanel.module.css'

const groups = [
  ['Surfaces', /^--(?:bg-|page-ground|ring|border-|control-|shadow-)/],
  ['Text and accents', /^--(?:text-|accent-|pill|switch-thumb-color)/],
  ['Type', /^--(?:fs-|lh-|font-)/],
  ['Spacing and controls', /^--(?:radius-|space-|button-|switch-|disabled-opacity)/],
  ['Motion', /^--(?:motion-|ease-|transition-|(?:fast|slow)-frame)/],
] as const

function currentTokens() {
  const style = getComputedStyle(document.body)
  const names = Array.from(style).filter(key => key.startsWith('--')).sort()
  return groups.map(([title, matches]) => ({
    title,
    rows: names.filter(name => matches.test(name)).map(name => ({
      name, value: style.getPropertyValue(name).trim(),
    })),
  }))
}

export function usePalette(visible: boolean, filter: string) {
  const [tokens, setTokens] = useState<ReturnType<typeof currentTokens>>([])
  useLayoutEffect(() => {
    if (!visible) return
    const read = () => setTokens(currentTokens())
    const watch = new MutationObserver(read)
    for (const target of [document.documentElement, document.body]) {
      watch.observe(target, { attributeFilter: ['class', 'data-theme', 'style'] })
    }
    watch.observe(document.head, { childList: true, characterData: true, subtree: true })
    read()
    return () => watch.disconnect()
  }, [visible])
  const query = 'tokens'.includes(filter) ? '' : filter
  return tokens.map(({ title, rows }) => ({
    title,
    rows: rows.filter(({ name, value }) => title.toLowerCase().includes(query)
      || name.includes(query) || value.toLowerCase().includes(query)),
  })).filter(group => group.rows.length)
}

export function Palette({ groups }: { groups: ReturnType<typeof usePalette> }) {
  return <>{groups.map(({ title, rows }) => (
    <section key={title}>
      <h4>{title}</h4>
      <dl class={styles.tokens}>
        {rows.map(({ name, value }) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>
              {typeof CSS !== 'undefined' && CSS.supports?.('color', value) &&
                <i style={{ backgroundColor: 'var(' + name + ')' }} aria-hidden="true" />}
              {value}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  ))}</>
}
