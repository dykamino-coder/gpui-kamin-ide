import {
  connectWorkspaceDrafts, draftOf, effortShown, modelsOf, planModelSelection, sentAttachment, type WorkspaceDraft,
} from '@kamin/bridge-client/composer'
const file = sentAttachment({ name: 'report.txt', path: '/project/report.txt', ext: 'txt' })
const draft: WorkspaceDraft = { text: 'from the other page', attachments: [file] }
const seen: string[] = []
const binding = connectWorkspaceDrafts({
  invoke: async channel => {
    if (channel !== 'workspace:draft:get') throw new Error('unexpected call')
    return { revision: 1, value: draft }
  },
  on: () => () => {},
})
const stop = binding.client.watch('a', value => seen.push(value.text))
await Promise.resolve()
if (seen[0] !== draft.text || draftOf(draft)?.draft.attachments[0]?.name !== file.name) throw new Error('draft entry')
stop()
binding.dispose()

const models = modelsOf('claude', undefined)
if (!models.length || planModelSelection('claude', models[0]!.model, 'codex').kind !== 'switch') throw new Error('model choice')
if (effortShown({ reportsEffort: true }, undefined, undefined).value !== 'auto') throw new Error('effort choice')
