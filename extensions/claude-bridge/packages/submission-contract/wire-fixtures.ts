import type { SubmissionRequest, SubmissionActionRequest, SubmissionReceipt } from './submission-wire.js'
import type { LegacyRequest, LegacyAction, LegacyReceipt } from './legacy-1.0.179.js'
import type { SubmissionRefusal } from './submission-validation.js'

type Frame = SubmissionRequest | SubmissionActionRequest | SubmissionReceipt
type LegacyFrame = LegacyRequest | LegacyAction | LegacyReceipt

/** Literal JSON is frozen alongside the 1.0.179 declarations, independently
 * of the current serializer. Each example must compile for both peers.
 * Changing a required field therefore breaks fixtures in every application.
 */
export const wireCases = [
  {
    name: 'legacy anonymous send',
    frame: { type: 'session:submitText', data: 'hello' },
    json: '{"type":"session:submitText","data":"hello"}',
  },
  {
    name: 'addressed send with original draft',
    frame: { type: 'session:submitText', data: 'hello', submissionId: 'q1', submissionContext: {
      original: { text: 'hello', attachments: [{ path: '/upload/a.txt', name: 'a.txt', ext: '.txt' }] },
    } },
    json: '{"type":"session:submitText","data":"hello","submissionId":"q1","submissionContext":{"original":{"text":"hello","attachments":[{"path":"/upload/a.txt","name":"a.txt","ext":".txt"}]}}}',
  },
  {
    name: 'acknowledgement',
    frame: { type: 'session:submission', sessionId: 's1', id: 'q1', text: 'hello', state: 'queued', cancelable: true, createdAt: 179 },
    json: '{"type":"session:submission","sessionId":"s1","id":"q1","text":"hello","state":"queued","cancelable":true,"createdAt":179}',
  },
  {
    name: 'refusal returns original',
    frame: { type: 'session:submission', sessionId: 's1', id: 'q1', state: 'cancelled', warning: 'busy', rejected: true,
      restore: { text: 'hello', attachments: [] } },
    json: '{"type":"session:submission","sessionId":"s1","id":"q1","state":"cancelled","warning":"busy","rejected":true,"restore":{"text":"hello","attachments":[]}}',
  },
  {
    name: 'refusal before a session exists has no session id',
    frame: { type: 'session:submission', id: 'q2', text: 'hello', state: 'cancelled', cancelable: false,
      warning: 'start failed', createdAt: 179, rejected: true },
    json: '{"type":"session:submission","id":"q2","text":"hello","state":"cancelled","cancelable":false,"warning":"start failed","createdAt":179,"rejected":true}',
  },
  {
    name: 'reconnect inventory',
    frame: { type: 'session:submission', sessionId: 's1', id: '', known: ['q1'] },
    json: '{"type":"session:submission","sessionId":"s1","id":"","known":["q1"]}',
  },
  {
    name: 'reconnect receipt cannot return a draft again',
    frame: { type: 'session:submission', sessionId: 's1', id: 'q1', state: 'read', uuid: 'u1', snapshot: true, committed: true },
    json: '{"type":"session:submission","sessionId":"s1","id":"q1","state":"read","uuid":"u1","snapshot":true,"committed":true}',
  },
  {
    name: 'dialog action',
    frame: { type: 'session:submission-action', id: 'q1', action: 'close-dialog', dialogEpoch: 'e1' },
    json: '{"type":"session:submission-action","id":"q1","action":"close-dialog","dialogEpoch":"e1"}',
  },
] satisfies { name: string; frame: Frame & LegacyFrame; json: string }[]

/** A malformed optional context is dropped and the send is kept, as the
 * 1.0.179 server did: refusing it would lose a message that peer delivered. */
export const degradedWireCases = [
  {
    name: 'malformed original draft',
    json: '{"type":"session:submitText","data":"hello","submissionId":"q1","submissionContext":{"original":{"text":"hello","attachments":[null]}}}',
    frame: { type: 'session:submitText', data: 'hello', submissionId: 'q1' },
  },
  {
    name: 'context that is not an object',
    json: '{"type":"session:submitText","data":"hello","submissionContext":"draft"}',
    frame: { type: 'session:submitText', data: 'hello' },
  },
] satisfies { name: string; json: string; frame: SubmissionRequest & LegacyRequest }[]

/** Frames of other families, including fields added by parallel changes
 * (tab session reuse, client elicitation relay, child agent index): the
 * submission boundary passes them through untouched. */
export const otherFamilyFrames: Record<string, unknown>[] = [
  { type: 'session:create', cwd: '/w', previousSessionId: 's0', futureOptional: 1 },
  { type: 'session:conversation-id', sessionId: 's1', conversationId: 'c2', revision: 2, continues: 'c1' },
  { type: 'client-elicitation:answer', v: 1, id: 'relay-1', action: 'accept', content: { city: 'Oslo' } },
  { type: 'jsonl:status', status: 'watching', segmentIndex: { boundaries: [], counts: [1], childAgents: [{ id: 'a', parent: null, state: 'running' }] } },
]

/** Requests and actions outside this contract, as a newer or broken client
 * sends them: refused for that message only, with what the sender needs to
 * act on it. The session and the socket stay. */
export const refusedWireCases = [
  {
    name: 'action of a newer client',
    json: '{"type":"session:submission-action","id":"q1","action":"retry"}',
    refusal: { type: 'session:submission-action', id: 'q1', field: 'action', reason: 'value' },
  },
  {
    name: 'send in a newer format',
    json: '{"type":"session:submitText","data":"hello","submissionId":"q2","wireVersion":2}',
    refusal: { type: 'session:submitText', id: 'q2', text: 'hello', field: 'wireVersion', reason: 'version' },
  },
  {
    name: 'action in an unknown format',
    json: '{"type":"session:submission-action","id":"q1","action":"cancel","wireVersion":0}',
    refusal: { type: 'session:submission-action', id: 'q1', field: 'wireVersion', reason: 'version' },
  },
  {
    name: 'send without text',
    json: '{"type":"session:submitText","submissionId":"q3"}',
    refusal: { type: 'session:submitText', id: 'q3', field: 'data', reason: 'shape' },
  },
  {
    name: 'anonymous send whose text is not a string',
    json: '{"type":"session:submitText","data":3}',
    refusal: { type: 'session:submitText', field: 'data', reason: 'shape' },
  },
  {
    name: 'send id that is not a string',
    json: '{"type":"session:submitText","data":"hello","submissionId":null}',
    refusal: { type: 'session:submitText', text: 'hello', field: 'submissionId', reason: 'shape' },
  },
] satisfies { name: string; json: string; refusal: SubmissionRefusal }[]

/** Receipts of a newer (or faulty) server: read without the fields that fail,
 * so the row keeps its last state and settles on the next receipt. */
export const degradedReceiptCases = [
  {
    name: 'state of a newer server',
    json: '{"type":"session:submission","sessionId":"s1","id":"q1","text":"hello","state":"steering"}',
    frame: { type: 'session:submission', sessionId: 's1', id: 'q1', text: 'hello' },
    dropped: ['state'],
  },
  {
    name: 'local response kind of a newer server',
    json: '{"type":"session:submission","sessionId":"s1","id":"q1","localResponse":"models","localResponseKind":"model-list"}',
    frame: { type: 'session:submission', sessionId: 's1', id: 'q1', localResponse: 'models' },
    dropped: ['localResponseKind'],
  },
  {
    name: 'newer format',
    json: '{"type":"session:submission","sessionId":"s1","wireVersion":2,"id":"q1","state":"read"}',
    frame: { type: 'session:submission', sessionId: 's1', id: 'q1', state: 'read' },
    dropped: ['wireVersion'],
  },
  {
    name: 'null warning and negative time',
    json: '{"type":"session:submission","id":"q1","state":"cancelled","warning":null,"createdAt":-1,"rejected":true}',
    frame: { type: 'session:submission', id: 'q1', state: 'cancelled', rejected: true },
    dropped: ['warning', 'createdAt'],
  },
  {
    name: 'navigation without detail',
    json: '{"type":"session:submission","id":"q1","state":"read","navigation":{"title":"Model"}}',
    frame: { type: 'session:submission', id: 'q1', state: 'read' },
    dropped: ['navigation.detail'],
  },
] satisfies { name: string; json: string; frame: SubmissionReceipt; dropped: string[] }[]

/** Receipts no row can take: skipped and reported, never a reconnect. */
export const unusableReceiptCases = [
  { name: 'no id', json: '{"type":"session:submission","sessionId":"s1","state":"read"}', field: 'id' },
  { name: 'id that is not a string', json: '{"type":"session:submission","id":7,"state":"read"}', field: 'id' },
]

/** Frames the strict conformance check refuses. */
export const invalidWireCases: unknown[] = [
  { type: 'session:submitText' },
  { type: 'session:submitText', data: 3 },
  { type: 'session:submitText', data: 'secret', wireVersion: 2 },
  { type: 'session:submitText', data: 'hello', submissionId: null },
  { type: 'session:submission-action', id: 'q1', action: 'unknown' },
  { type: 'session:submission-action', id: 'q1', action: 'cancel', wireVersion: 0 },
  { type: 'session:submission', sessionId: 's1' },
  { type: 'session:submission', sessionId: 3, id: 'q1' },
  { type: 'session:submission', sessionId: 's1', id: 'q1', state: 'unknown' },
  { type: 'session:submission', sessionId: 's1', id: 'q1', known: [1] },
  { type: 'session:submission', sessionId: 's1', id: 'q1', committed: null },
  { type: 'session:submission', sessionId: 's1', id: 'q1', createdAt: -1 },
  { type: 'session:submission', sessionId: 's1', id: 'q1', createdAt: Infinity },
  { type: 'session:submission', sessionId: 's1', id: 'q1', wireVersion: '1' },
  { type: 'session:submission', sessionId: 's1', id: 'q1', navigation: { title: 'missing detail' } },
]
