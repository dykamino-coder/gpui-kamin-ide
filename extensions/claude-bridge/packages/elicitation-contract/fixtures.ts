// Shared examples of the relay's messages: the client's and the server's tests
// both serialise and read these, so a change of a required field breaks both.
import {
  CLIENT_ELICITATION_ANSWER,
  CLIENT_ELICITATION_CANCEL,
  CLIENT_ELICITATION_REQUEST,
  CLIENT_ELICITATION_VERSION,
  type ClientElicitationAnswer,
  type ClientElicitationCancel,
  type ClientElicitationRequest,
} from './index'

export const FORM_REQUEST: ClientElicitationRequest = {
  type: CLIENT_ELICITATION_REQUEST,
  v: CLIENT_ELICITATION_VERSION,
  id: 'relay-form-1',
  serverName: 'weather',
  mode: 'form',
  message: 'Which city?',
  requestedSchema: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] },
  elicitationId: 'ask-1',
}

export const URL_REQUEST: ClientElicitationRequest = {
  type: CLIENT_ELICITATION_REQUEST,
  v: CLIENT_ELICITATION_VERSION,
  id: 'relay-url-1',
  serverName: 'weather',
  mode: 'url',
  message: 'Sign in to continue',
  url: 'https://example.test/sign-in',
}

export const CANCEL: ClientElicitationCancel = { type: CLIENT_ELICITATION_CANCEL, v: CLIENT_ELICITATION_VERSION, id: 'relay-form-1' }

export const ACCEPT: ClientElicitationAnswer = {
  type: CLIENT_ELICITATION_ANSWER,
  v: CLIENT_ELICITATION_VERSION,
  id: 'relay-form-1',
  action: 'accept',
  content: { city: 'Oslo' },
}

/** Messages a receiver must refuse, with the id it can still answer. */
export const MALFORMED_REQUESTS: readonly { value: unknown; id?: string }[] = [
  { value: null },
  { value: { ...FORM_REQUEST, id: '' } },
  { value: { ...FORM_REQUEST, v: 2 }, id: 'relay-form-1' },
  { value: { ...FORM_REQUEST, serverName: 7 }, id: 'relay-form-1' },
  { value: { ...FORM_REQUEST, mode: 'device' }, id: 'relay-form-1' },
  { value: { ...FORM_REQUEST, requestedSchema: ['city'] }, id: 'relay-form-1' },
  { value: { ...URL_REQUEST, url: 'file:///etc/passwd' }, id: 'relay-url-1' },
  { value: { ...URL_REQUEST, url: undefined }, id: 'relay-url-1' },
]
