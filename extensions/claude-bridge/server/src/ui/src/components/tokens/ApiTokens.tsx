import { FormField } from '../shared/FormField'
import { action } from '../shared/controls'
import { signal } from '@preact/signals'
import { useEffect } from 'preact/hooks'
import { copyText } from '@kamin/bridge-ui/copy-text'
import { Modal } from '../shared'
import styles from './ApiTokens.module.css'
import { callJson } from '../../services/http'
import { ask, tell } from '../../signals/ask'
import { TokensTable, type ApiToken } from './TokensTable'
import { errorText } from '@kamin/bridge-contracts/error-text'

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

const tokens = signal<ApiToken[]>([])
const loading = signal(false)
const showModal = signal(false)
const newName = signal('')
const creating = signal(false)
const copiedId = signal<string | null>(null)

// ---------------------------------------------------------------------------
// API helpers
// ---------------------------------------------------------------------------

async function fetchTokens() {
  loading.value = true
  try {
    tokens.value = (await callJson('tokens.list')) as ApiToken[]
  } catch (error) {
    tell('The tokens did not load', errorText(error))
  } finally {
    loading.value = false
  }
}

async function handleCreate() {
  if (creating.value || !newName.value.trim()) return
  creating.value = true
  try {
    await callJson('tokens.create', { json: { name: newName.value.trim() } })
    showModal.value = false
    newName.value = ''
  } catch (error) {
    // The form stays open behind the notice, with the name in it.
    return tell('The token was not created', errorText(error))
  } finally {
    creating.value = false
  }
  await fetchTokens()
}

async function handleDelete({ id, name }: ApiToken) {
  const agreed = await ask({
    title: 'Delete token?',
    text: `Clients that connect with “${name}” will lose access to this server. This cannot be undone.`,
    action: 'Delete',
  })
  if (!agreed) return
  try {
    await callJson('token.delete', { params: { id } })
  } catch (error) {
    return tell('The token was not deleted', errorText(error))
  }
  await fetchTokens()
}

async function copyToClipboard(text: string, id: string) {
  try {
    await copyText(document, text)
  } catch (error) {
    return tell('The token was not copied', errorText(error))
  }
  copiedId.value = id
  setTimeout(() => {
    if (copiedId.value === id) copiedId.value = null
  }, 1500)
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function ApiTokens() {
  useEffect(() => {
    fetchTokens()
  }, [])

  const openCreate = () => {
    newName.value = ''
    showModal.value = true
  }

  return (
    <div class={styles.container}>
      {/* Header */}
      <div class={styles.header}>
        <i class={`fa-solid fa-key ${styles.headerIcon}`} />
        API Tokens
        <span class={styles.subtitle}>{tokens.value.length} tokens</span>
        <button class={action.primary} onClick={openCreate}>
          <i class="fa-solid fa-plus" />
          Create Token
        </button>
      </div>

      {/* Token table */}
      {tokens.value.length === 0 ? (
        <div class={styles.empty}>
          <i class="fa-solid fa-key" />
          <div>No tokens yet. Create one to start using the API.</div>
        </div>
      ) : (
        <TokensTable
          tokens={tokens.value}
          copiedId={copiedId.value}
          onCopy={({ token, id }) => copyToClipboard(token, id)}
          onDelete={handleDelete}
        />
      )}

      {/* Usage instructions */}
      <div class={styles.guide}>
        <div class={styles.guideHeader}>
          <i class="fa-solid fa-plug" />
          How to Connect
        </div>
        <div class={styles.guideContent}>
          <ol
            style={{
              margin: 0,
              paddingLeft: '20px',
              color: 'var(--text-secondary)',
              fontSize: '13px',
              lineHeight: '1.8',
            }}
          >
            <li>Create a token above</li>
            <li>Download and install the KaminADE client</li>
            <li>Enter the server URL and your token in the client settings</li>
            <li>Click Connect — you're ready to use Claude</li>
          </ol>
        </div>
      </div>

      {/* Create modal */}
      <Modal
        isOpen={showModal.value}
        onClose={() => {
          showModal.value = false
        }}
        title="Create API Token"
        size="sm"
        footer={
          <>
            <button
              class={action.ghost}
              onClick={() => {
                showModal.value = false
              }}
            >
              Cancel
            </button>
            <button
              class={action.primary}
              form="create-token"
              type="submit"
              aria-busy={creating.value}
              disabled={creating.value || !newName.value.trim()}
            >
              {creating.value ? 'Creating...' : 'Create'}
            </button>
          </>
        }
      >
        <form
          id="create-token"
          onSubmit={(event) => {
            event.preventDefault()
            void handleCreate()
          }}
        >
          <FormField
            id="token-name"
            label="Name"
            value={newName.value}
            required
            autoFocus
            placeholder="e.g. My Laptop, John, Work PC"
            onEdit={(value) => {
              newName.value = value
            }}
          />
        </form>
      </Modal>
    </div>
  )
}
