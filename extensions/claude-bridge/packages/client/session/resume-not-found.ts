// The recovery card replaces only this notice. A different failure on retry
// (e.g. rejected configuration) still needs its own explanation.
export const RESUME_NOT_FOUND = 'This conversation was not found on the Bridge server. Choose Retry or Start new conversation to continue.'

export function resumeNotFoundError(): Error {
  return Object.assign(new Error(RESUME_NOT_FOUND), { code: 'RESUME_NOT_FOUND' })
}
