// Подписи очереди собраны вместе; язык берётся из локали страницы/браузера.
export function queueLabels() {
  const ru = (document.documentElement.lang || navigator.language).toLowerCase().startsWith('ru')
  return ru ? {
    queued: 'В очереди', sending: 'Отправляется',
    position: (n: number, total: number) => `${n} из ${total}${n === 1 ? ' · первым' : ''}`,
    push: 'Отправить сейчас', interrupt: 'Прервать и отправить', cancel: 'Отменить',
    pushHint: 'Передать сообщение в текущий ход, не прерывая его',
    interruptHint: 'Прервать текущий ход и отправить это сообщение',
    cancelHint: 'Убрать это сообщение из очереди до доставки агенту',
  } : {
    queued: 'Queued', sending: 'Sending',
    position: (n: number, total: number) => `${n} of ${total}${n === 1 ? ' · next' : ''}`,
    push: 'Send now', interrupt: 'Interrupt and send', cancel: 'Cancel',
    pushHint: 'Deliver this message into the current turn without interrupting it',
    interruptHint: 'Interrupt the current turn and send this message',
    cancelHint: 'Remove this message from the queue before delivery to the agent',
  }
}

// UUID строки меняется при подтверждении доставки. Слот действий переживает
// перемонтирование пузыря, но не растёт вместе со всей историей разговора.
const reserved = new Set<string>()
export function reserveQueueSlot(tab: string, id: string, pending: boolean): boolean {
  const key = `${tab}:${id}`
  if (pending) {
    reserved.add(key)
    if (reserved.size > 1024) reserved.delete(reserved.values().next().value!)
  }
  return reserved.has(key)
}
