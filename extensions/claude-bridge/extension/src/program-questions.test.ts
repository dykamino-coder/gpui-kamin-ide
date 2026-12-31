import { expect, it, vi } from 'vitest'
import type { Modal } from 'kaminide'
import type { Webview } from 'vscode'
import type { QuestionReply } from '@kamin/bridge-contracts/program-question'

vi.mock('vscode', () => ({ Uri: { joinPath: () => 'file:///pages' } }))
vi.mock('./webview-html', () => ({ PAGES_DIR: 'pages', loadWebviewHtml: () => '<html lang="en">' }))
import { ProgramQuestions } from './program-questions'

function wire<T>() {
  const listeners = new Set<(value: T) => void>()
  return {
    listen: (receive: (value: T) => void) => {
      listeners.add(receive)
      return { dispose: () => listeners.delete(receive) }
    },
    send(value: T) { for (const receive of listeners) receive(value) },
  }
}

function page() {
  const port = wire<unknown>()
  return { ...port, html: '', onDidReceiveMessage: port.listen, reply: vi.fn(async (_reply: QuestionReply) => true), asWebviewUri: () => 'file:///pages' }
}

function setup() {
  const webview = page()
  const end = wire<string>()
  const modal = { webview, show: vi.fn(), closable: true, onDidDispose: end.listen, dispose: () => end.send('disposed') }
  const createModal = vi.fn(() => modal as unknown as Modal)
  const detached = vi.fn()
  const deferQuestion = vi.fn(async () => {})
  const sendTo = (view: ReturnType<typeof page>, frame: { kind: string; channel: string; args: [QuestionReply] }) => {
    if (frame.kind !== 'event' || frame.channel !== 'program:question-end') throw new Error('Unexpected frame')
    return view.reply(frame.args[0])
  }
  const questions = new ProgramQuestions({ createModal } as never, { sendTo, deferQuestion, attach: () => ({ dispose: detached }) } as never, {} as never)
  const chat = page()
  const zen = page()
  for (const view of [chat, zen]) questions.listen(view as unknown as Webview)
  const programQuestion = { kind: 'hooks', id: 'project:a"><script>', requested: true }
  chat.send({ programQuestion, ticket: 'a' })
  zen.send({ programQuestion, ticket: 'b' })
  return { webview, chat, zen, createModal, end, modal, detached, deferQuestion, questions, programQuestion }
}

it('opens one review for two chats and waits for content before showing', () => {
  const { webview, createModal, modal, chat, zen, detached } = setup()
  expect(createModal).toHaveBeenCalledTimes(1)
  expect(webview.html).not.toContain('<script>')
  expect(modal.show).not.toHaveBeenCalled()
  webview.send({ programDialog: 'ready', height: 393.5 })
  expect(modal.show).toHaveBeenCalledWith({ width: 650, height: 394 })
  webview.send({ programDialog: 'saving', busy: true })
  expect(modal.closable).toBe(false)
  webview.send({ programDialog: 'done' })
  expect(detached).toHaveBeenCalledTimes(1)
  expect(chat.reply).toHaveBeenCalledWith({ ticket: 'a', questionEnd: 'answered' })
  expect(zen.reply).toHaveBeenCalledWith({ ticket: 'b', questionEnd: 'answered' })
})

it.each([['closed', 'dismissed'], ['unshown', 'local']])('handles a dialog that ended as %s', (reason, questionEnd) => {
  const { chat, end } = setup()
  end.send(reason)
  expect(chat.reply).toHaveBeenCalledWith({ ticket: 'a', questionEnd })
})

it('leaves older hosts on the embedded page', () => {
  const questions = new ProgramQuestions(undefined, {} as never, {} as never)
  expect(questions.mark('<html lang="en">')).toBe('<html lang="en">')
})

it('bounds the preferred size of a long review', () => {
  const { webview, modal } = setup()
  webview.send({ programDialog: 'ready', height: 409 })
  webview.send({ programDialog: 'ready', height: 930 })
  expect(modal.show).toHaveBeenLastCalledWith({ width: 650, height: 930 })
  webview.send({ programDialog: 'ready', height: 5000 })
  expect(modal.show).toHaveBeenLastCalledWith({ width: 650, height: 4096 })
})

it('defers the displayed version once even when its page leaves and does not await the write', () => {
  const { webview, deferQuestion, end, programQuestion, chat, detached } = setup()
  deferQuestion.mockReturnValue(new Promise(() => {}))
  const review = { hooks: ['A'], approved: ['old'] }
  webview.send({ programDialog: 'review', review })
  end.send('closed')
  expect(deferQuestion).toHaveBeenCalledExactlyOnceWith(programQuestion, review)
  expect(chat.reply).toHaveBeenCalledWith(expect.objectContaining({ questionEnd: 'dismissed', revision: '[["A"],["old"]]' }))
  expect(detached).toHaveBeenCalledOnce()
})

it('rejoins a dismissed review on reveal until that page accepts its reply', async () => {
  vi.useFakeTimers()
  try {
    const { chat, zen, webview, programQuestion, createModal, questions } = setup()
    const request = { ticket: 'a', programQuestion }
    zen.send(request)
    chat.reply.mockResolvedValueOnce(false)
    webview.send({ programDialog: 'later' })
    await vi.advanceTimersByTimeAsync(20)
    chat.send(request)
    await vi.advanceTimersByTimeAsync(170)
    expect(createModal).toHaveBeenCalledOnce()
    expect(chat.reply).toHaveBeenCalledTimes(2)
    for (const view of [chat, zen]) expect(view.reply).toHaveBeenCalledWith({ ticket: 'a', questionEnd: 'dismissed' })
    questions.dispose()
  } finally { vi.useRealTimers() }
})

it('acknowledges each ticket, retrying a refused end without asking twice', async () => {
  vi.useFakeTimers()
  try {
    const { chat, webview, programQuestion, createModal, questions } = setup()
    chat.send({ ticket: 'other', programQuestion: { ...programQuestion, requested: false } })
    chat.reply.mockResolvedValueOnce(false)
    webview.send({ programDialog: 'done' })
    await vi.advanceTimersByTimeAsync(150)
    expect(chat.reply.mock.calls.map(([reply]) => reply.ticket)).toEqual(['a', 'other', 'a'])
    expect(createModal).toHaveBeenCalledOnce()
    questions.dispose()
  } finally { vi.useRealTimers() }
})
