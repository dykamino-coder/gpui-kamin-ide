export {
  type WorkspaceDraftUpdate,
  type ReturnedOver,
  type WorkspaceDraftState,
  type WorkspaceDraftWireState,
  type WorkspaceDraftReply,
  type WorkspaceDraftWireReply,
  emptyDraft,
  type CheckedDraft,
  type RefusalRestore,
  draftOf,
  validAttachment,
  attachmentLabel,
  unrestoredNotice,
  sentAttachment,
  MAX_DRAFT_BYTES,
  utf8Bytes,
  formatBytes,
  messageTooLarge,
  hasImageDataPrefix,
  type WorkspaceDraft,
} from './composer/draft.js'
export {
  MAX_REOPEN_IMAGE_BYTES,
  imageExtensions,
  imageMime,
  imageFileName,
  clipboardImageName,
} from './composer/attachment-formats.js'
export {
  isUploadPath,
  isFolderUploadPath,
  isUploadedImage,
  canRestorePreview,
} from './composer/upload-reference.js'
export {
  type ShownMessage,
  wholeDraft,
} from './composer/whole-draft.js'
export {
  type DraftStatus,
  type WorkspaceDraftCalls,
  WorkspaceDraftClient,
} from './composer/draft-client.js'
export { connectWorkspaceDrafts, type DraftTransport, type DraftEvents, type WorkspaceDrafts } from './composer/workspace.js'

// The model and the reasoning level of the next message: what a selector lists,
// what it shows for a chat, and what a pick does.
export { CLAUDE_MODELS, DEFAULT_MODEL_ID, isPreviousClaudeModel, previousClaudeFamily } from './composer/claude-models.js'
export {
  modelOption, modelOptions, modelsOf, pickedModel, planModelSelection, selectedOption,
  type ModelOption, type ModelSelection,
} from './composer/model-options.js'
export {
  AUTO_EFFORT, EFFORT_OPTIONS, effortMenuOptions, effortShown, levelOption, reportedEffortOptions, variantEffortOf,
  type EffortOption,
} from './composer/effort-options.js'

// The list of commands under the field and what Enter does with it.
export { commandList, enterInCommands, moveInCommands, type CommandEnter, type CommandList } from './composer/command-list.js'
