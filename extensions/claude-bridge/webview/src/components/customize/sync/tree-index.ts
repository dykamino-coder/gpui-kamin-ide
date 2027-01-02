//! Единый порядок обхода пользовательских и проектных файлов. Закрытые ветки
//! не создают строк. Смена активной строки или выбранного файла индекс не меняет.
import { joinServerPath, type SyncTreePayload, type TreeNode } from './sync-format'

interface Root {
  name: string
  path: string
  label: string
  tree: TreeNode[]
  title: string
}

function roots(data: SyncTreePayload): Root[] {
  const result = data.projects.map(project => ({
    name: project.projectPath.split(/[\\/]/).slice(-2).join('/'),
    path: project.path, label: '', tree: project.tree, title: project.projectPath,
  }))
  if (data.user.tree.length) result.unshift({
    name: 'User-level', path: data.user.path, label: `users/${data.tokenId}`,
    tree: data.user.tree, title: 'User-level',
  })
  return result
}

// До нескольких экранов сохраняем прежнее раскрытие. Для большого набора
// прекращаем подсчёт сразу при превышении порога.
export function smallTree(data: SyncTreePayload) {
  let remaining = 60
  function fits(nodes: TreeNode[]): boolean {
    remaining -= nodes.length
    return remaining >= 0 && nodes.every(node => !node.children || fits(node.children))
  }
  return fits(data.user.tree) && data.projects.every(project => fits(project.tree))
}

export interface TreeRow {
  path: string
  label: string
  name: string
  title: string
  size?: number
  parent?: TreeRow
  level: number
  position: number
  siblings: number
  folder: boolean
  expanded?: boolean
}

export function treeIndex(data: SyncTreePayload, openSmall: boolean, overrides: Map<string, boolean>) {
  const rows: TreeRow[] = []
  const positions = new Map<string, number>()
  function visit(nodes: (Root | TreeNode)[], parent?: TreeRow) {
    nodes.forEach((node, i) => {
      const root = 'tree' in node
      const path = root ? node.path : joinServerPath([parent!.path, node.name])
      const label = root ? node.label : parent?.label ? `${parent.label}/${node.name}` : node.name
      const children = root ? node.tree : node.children
      const expanded = children?.length ? overrides.get(path) ?? (root || openSmall) : undefined
      const row: TreeRow = {
        path, label, name: node.name, title: root ? node.title : label,
        parent, level: (parent?.level ?? 0) + 1, position: i + 1, siblings: nodes.length,
        folder: root || node.type === 'dir', expanded, size: root ? undefined : node.size,
      }
      positions.set(path, rows.length)
      rows.push(row)
      if (expanded) visit(children!, row)
    })
  }
  visit(roots(data))
  return { rows, positions }
}
