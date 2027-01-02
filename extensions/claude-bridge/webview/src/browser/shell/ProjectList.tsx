//! Снимок до перестановки секций сохраняет положение строки и клавиатуру.
import { Component, createRef, type ComponentChildren, type RefObject } from 'preact'
import { Strip } from '../../components/ui/Strip'

const items = '.ws-session-row,.ws-project-header'
type Position = {
  anchor?: HTMLElement | null
  top?: number
  focus?: HTMLElement | null
  header?: HTMLElement | null
}

export type Selection = { selection: RefObject<HTMLDivElement | null> }

export class ProjectList extends Component<Selection & { children: ComponentChildren }> {
  private list = createRef<HTMLDivElement>()
  private over: HTMLElement | null = null

  getSnapshotBeforeUpdate(): Position {
    const list = this.list.current!
    const focus = list.contains(document.activeElement) ? document.activeElement as HTMLElement : null
    const header = focus?.closest('.ws-project')?.querySelector<HTMLElement>('.ws-project-header')
    const anchor = this.over?.isConnected ? this.over : focus?.closest<HTMLElement>(items)
    return { focus, header, anchor, top: anchor?.getBoundingClientRect().top }
  }

  componentDidUpdate(_: unknown, __: unknown, { anchor, top, focus, header }: Position) {
    const list = this.list.current!
    // При возобновлении вместо сохранённой строки появляется открытая.
    function current(row: HTMLElement | null | undefined) {
      if (row?.isConnected) return row
      const id = row?.dataset.conversation
      if (id) return Array.from(list.querySelectorAll<HTMLElement>('[data-conversation]'))
        .find(el => el.dataset.conversation === id)
    }
    if (focus && document.activeElement === document.body) {
      const target = focus.isConnected ? focus :
        current(focus.closest('.ws-session-row'))?.querySelector<HTMLElement>('.ws-session-open') ?? header
      if (target?.isConnected) target.focus({ preventScroll: true })
    }
    if (top === undefined) return
    const row = current(anchor)
    if (this.over === anchor) this.over = row ?? null
    if (!row) return
    const delta = row.getBoundingClientRect().top - top
    if (delta) list.scrollTop += delta
  }

  render() {
    return <div class="ws-projects" ref={this.list}
      onPointerOver={event => { this.over = (event.target as Element).closest(items) }}
      onPointerLeave={() => { this.over = null }}
      onPointerCancel={() => { this.over = null }}>
      {this.props.children}
      <Strip items={items} selection={this.props.selection} />
    </div>
  }
}
