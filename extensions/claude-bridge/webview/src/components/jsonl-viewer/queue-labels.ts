// The language comes from the page's settings, as for the other labels of the webview.
export function queueLabels() {
  const ru = (document.documentElement.lang || navigator.language).toLowerCase().startsWith('ru')
  return ru ? {
    asFile: 'Отправлено файлом', queued: 'В очереди', sending: 'Отправляется', cutIn: 'Отправлено в текущий ход',
    noConnection: 'Ждёт связи', noConnectionHint: 'Сообщение сохранено и уйдёт, когда связь вернётся',
    cutInWaits: 'Агент прочтёт после текущего шага',
    cutInHint: 'Сообщение передано в идущий ход, не прерывая его',
    position: (n: number, total: number) => `${n} из ${total}${n === 1 ? ' · первым' : ''}`,
    push: 'Отправить сейчас', interrupt: 'Прервать и отправить', cancel: 'Отменить',
    pushHint: 'Передать сообщение в текущий ход, не прерывая его',
    interruptHint: 'Прервать текущий ход и отправить это сообщение',
    cancelHint: 'Убрать это сообщение из очереди до доставки агенту',
    expand: (n?: number) => n === undefined ? 'Развернуть' : `Развернуть (${n} строк)`, collapse: 'Свернуть',
  } : {
    asFile: 'Sent as a file', queued: 'Queued', sending: 'Sending', cutIn: 'Sent into the running turn',
    noConnection: 'Waiting for the connection', noConnectionHint: 'The message is kept and goes out when the connection is back',
    cutInWaits: 'The agent reads it after the current step',
    cutInHint: 'Delivered into the running turn without interrupting it',
    position: (n: number, total: number) => `${n} of ${total}${n === 1 ? ' · next' : ''}`,
    push: 'Send now', interrupt: 'Interrupt and send', cancel: 'Cancel',
    pushHint: 'Deliver this message into the current turn without interrupting it',
    interruptHint: 'Interrupt the current turn and send this message',
    cancelHint: 'Remove this message from the queue before delivery to the agent',
    expand: (n?: number) => n === undefined ? 'Expand' : `Expand (${n} lines)`, collapse: 'Collapse',
  }
}
