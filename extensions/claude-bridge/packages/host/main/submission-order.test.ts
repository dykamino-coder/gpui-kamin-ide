import { expect, it, vi } from 'vitest'
import { INVOKE, SEND } from '@kamin/bridge-contracts/page-channels'
import { SubmissionOrder } from './sent-draft'

vi.mock('./ipc/drafts', () => ({}))

// Every new page method must either identify its chat or be reviewed here.
// A conversation id (history) or connector id does not identify an open tab.
const independent = new Set([
  'agent:new-session', 'agents:list', 'attachment:folder', 'attachment:image', 'base-prompt:get',
  'base-prompt:set', 'bridge:create-token', 'bridge:open-chat', 'bridge:server-fetch',
  'bridge:server-version', 'connect', 'diag:renderer-sample', 'diag:save', 'disconnect', 'extensions:check',
  'extensions:disable', 'extensions:enable', 'extensions:folder', 'extensions:install', 'extensions:list',
  'extensions:remove', 'extensions:update', 'file-tree:list-dir', 'file-tree:rename', 'file-tree:unwatch',
  'file-tree:watch', 'file-viewer:read', 'file-viewer:read-binary', 'file-viewer:unwatch',
  'file-viewer:watch', 'file-viewer:write', 'fs:path-exists', 'fs:read-base64', 'get-config',
  'get-connection-state', 'get-cwd', 'get-editor-selection', 'get-machine-id', 'home-sync:get',
  'home-sync:set', 'hooks:active', 'hooks:clear-log', 'hooks:delete', 'hooks:get-library',
  'hooks:get-plugin-approval', 'hooks:install-template', 'hooks:list', 'hooks:list-all',
  'hooks:list-pending-plugin-approvals', 'hooks:plugin-approval-upload', 'hooks:put-off-review', 'hooks:save',
  'hooks:set-plugin-approval', 'hooks:test', 'jsonl:download-all', 'layout:get', 'layout:set', 'logs:clear',
  'logs:list', 'lsp:list', 'lsp:restart', 'mcp-deny', 'mcp-respond', 'mcp:add-server', 'mcp:clear-test-log',
  'mcp:get-prompt', 'mcp:get-prompts', 'mcp:get-resources', 'mcp:get-servers', 'mcp:get-test-log',
  'mcp:oauth-connect', 'mcp:oauth-disconnect', 'mcp:oauth-status', 'mcp:read-resource', 'mcp:registry-list',
  'mcp:remove-server', 'mcp:status', 'mcp:test-server', 'mcp:toggle-server', 'mcp:update-server',
  'monitors:get-log', 'monitors:list', 'notifications:get', 'notifications:set', 'open-external',
  'open-file-dialog', 'open-folder', 'open-image-dialog', 'output-styles:list', 'plugins:add-marketplace',
  'plugins:browse-marketplace', 'plugins:browse-nested-marketplace', 'plugins:catalog-icon', 'plugins:compatibility',
  'plugins:get-contents', 'plugins:get-options-schema', 'plugins:get-source-path', 'plugins:install',
  'plugins:install-local', 'plugins:list-installed', 'plugins:list-marketplaces',
  'plugins:refresh-all-marketplaces', 'plugins:remove-marketplace', 'plugins:retry-plugin-source',
  'plugins:save-options', 'plugins:set-enabled', 'plugins:set-marketplace-auth',
  'plugins:set-marketplace-autoupdate', 'plugins:uninstall', 'plugins:update-marketplace', 'read-clipboard',
  'read-clipboard-files', 'save-clipboard-image', 'save-dropped-file', 'select-folder', 'session:delete-data',
  'session:get-saved', 'session:remove-saved', 'session:resume', 'set-config', 'shells:list',
  'show-notification', 'skills:create', 'skills:delete', 'skills:open', 'skills:read',
  'skills:show-in-folder', 'sources:found', 'sources:leave', 'sources:list', 'sources:offer',
  'sources:put-off', 'sources:take', 'sync:force', 'tab:create', 'tab:get-active', 'tab:list',
  'tab:list-snapshot', 'tabs:restore-state', 'tabs:save-state', 'theme:set', 'tools:available', 'toolusage:open', 'view:start',
  'vscode:is-available', 'vscode:open', 'whisper:transcribe', 'write-clipboard',
])

it('classifies every invoke and send in the page contract for submission ordering', async () => {
  const order = new SubmissionOrder()
  const pending = order.send('pty-submit-text', ['chat'], () => Promise.resolve())
  const channels = new Set([...Object.values(INVOKE), ...Object.values(SEND)])
  const unbound = new Set<string>()
  for (const channel of channels) {
    const args = channel === 'pty:spawn' ? [{ tabId: 'chat' }] : ['chat', 'chat', 'chat', 'chat']
    if (!order.before(channel, args)) unbound.add(channel)
  }
  await pending
  expect(unbound).toEqual(independent)
})
