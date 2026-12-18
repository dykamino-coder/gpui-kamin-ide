import path from 'node:path'
import { vi } from 'vitest'
import { CodexNavigation } from './navigation'
import { NavigationStore } from './navigation-store'
import { navigationHome } from './navigation-files.fixture'
import type { HistoryPage, HistoryTurn } from './codex-session'

export function fixture(count = 4, steers = 2) {
  const home = navigationHome()
  const store = new NavigationStore(path.join(home, 'navigation.json'))
  let turns: HistoryTurn[] = []
  // Начальная история публикуется одной транзакцией. Инкрементальная запись
  // remember/accepted проверяется отдельным тестом с повторным открытием.
  if (count)
    store.update((state) => {
      for (let i = 0; i < count; i++)
        for (let j = 0; j <= steers; j++)
          state.sources[`s${i}-${j}`] = {
            draft: { text: `original ${i}-${j}\n────\n(current)`, attachments: [] },
            turnId: `t${i}`,
            boundary: j === 0,
          }
    })
  for (let i = 0; i < count; i++) {
    turns.unshift({
      id: `t${i}`,
      status: 'completed',
      items: [{ type: 'userMessage', id: `i${i}`, clientId: `s${i}-0` }],
    })
  }
  const api = {
    history: vi.fn(async (_cursor?: string): Promise<HistoryPage> => ({
      data: turns.map(({ items: _, ...turn }) => turn),
      nextCursor: null,
    })),
    // thread/items/list has no turn status; status belongs to turns/list.
    historyTurn: vi.fn(async (id: string): Promise<HistoryTurn> => ({
      id,
      items: turns.find((turn) => turn.id === id)?.items,
    })),
    revert: vi.fn(async (id: string) => {
      turns = turns.slice(turns.findIndex((turn) => turn.id === id) + 1)
    }),
  }
  const release = vi.fn()
  const hooks = {
    busy: vi.fn(() => false),
    hold: vi.fn(async () => release),
    prepare: vi.fn((id: string) =>
      turns.slice(0, turns.findIndex((turn) => turn.id === id) + 1).map((turn) => turn.id),
    ),
    apply: vi.fn(),
  }
  const open = () => new CodexNavigation(new NavigationStore(store.file), () => api, hooks)
  const navigation = new CodexNavigation(store, () => api, hooks)
  const choose = async (index: number) => {
    const listed = await navigation.run('', 'list')
    const picked = await navigation.run(listed.choices![index]!.command.replace('/rewind ', ''), 'pick')
    return picked.choices![0]!.command.replace('/rewind ', '')
  }
  return {
    home,
    store,
    api,
    hooks,
    release,
    navigation,
    open,
    choose,
    setTurns: (value: HistoryTurn[]) => {
      turns = value
    },
  }
}
