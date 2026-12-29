import { action } from '../shared/controls'
import styles from './TokensTable.module.css'

export interface ApiToken {
  id: string
  name: string
  token: string
  createdAt: string
}

function maskToken(token: string): string {
  if (token.length <= 8) return token
  return token.slice(0, 4) + '•'.repeat(Math.min(token.length - 8, 12)) + token.slice(-4)
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString('en-GB', { day: '2-digit', month: '2-digit', year: 'numeric' })
}

export function TokensTable(props: {
  tokens: ApiToken[]
  copiedId: string | null
  onCopy(token: ApiToken): void
  onDelete(token: ApiToken): void
}) {
  return (
    <div class={styles.tableWrap}>
      <table class={styles.table}>
        <thead>
          <tr>
            <th>Name</th>
            <th>Token</th>
            <th>Created</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {props.tokens.map((token) => (
            <tr key={token.id}>
              <td class={styles.cellName}>{token.name}</td>
              <td>
                <div class={styles.cellToken}>
                  <code class={styles.tokenCode}>{maskToken(token.token)}</code>
                  <button class={action.icon} onClick={() => props.onCopy(token)} title="Copy token">
                    <i class={props.copiedId === token.id ? 'fa-solid fa-check' : 'fa-solid fa-copy'} />
                  </button>
                </div>
              </td>
              <td class={styles.cellDate}>{formatDate(token.createdAt)}</td>
              <td class={styles.cellActions}>
                <button class={action.deleteIcon} onClick={() => props.onDelete(token)} title="Delete token">
                  <i class="fa-solid fa-trash" />
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
