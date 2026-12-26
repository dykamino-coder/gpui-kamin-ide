// session:activity → onSessionIdle debounce extracted from
// connection-manager.ts (Sprint 5 / Stage E1).
//
// Fires `onIdle` only on a real working→idle transition, debounced so a
// quick dip-then-resume doesn't trigger a "finished" toast. Also requires
// that we saw a real working spell within the last minute — otherwise the
// initial idle on connection would spam toasts.

import type { TurnBounds } from '../session/stopped-turn.js'

const DEBOUNCE_MS = 500
/** Сколько простой обязан продержаться, чтобы ЭВРИСТИЧЕСКИЙ простой закрыл
 *  виток на сервере, который умеет хуки.
 *
 *  Прежняя правка BR-23 просто запрещала таким простоям закрывать виток — и
 *  на связке, где завершение витка приезжает только эвристикой, уведомление
 *  о завершении пропало целиком (проверено A/B на живом приложении: на 1.0.60
 *  тост есть, на 1.0.61 его нет). Источник состояния больше не решает, будет
 *  уведомление или нет; он решает лишь, СКОЛЬКО ждать подтверждения. Мигания
 *  во время оркестрации возвращаются в работу за доли секунды и до этого
 *  порога не доживают, а настоящий конец витка — доживает. */
const OSC_CONFIRM_MS = 4_000
const RECENT_WORK_WINDOW_MS = 60_000
// After a (re)connect the server replays cached status, which can include a
// stale `isWorking:true` for an already-idle session; the immediate working→idle
// that follows would fire a bogus "Session finished" toast on plain session open.
// Suppress idle FIRING (not tracking) for a short window after `armSettle()`.
//
// Фикс C17 (аудит #70): фиксированных 4с не хватало реплею КРУПНОЙ сессии
// (десятки секунд) — блип прилетал после окна и тостил «finished» на ровном
// месте. Окно теперь держится ДО replayComplete (noteReplayComplete) с
// жёстким капом, плюс короткая грация после него на хвост статус-флаша.
const SETTLE_MS = 4_000
const SETTLE_HARD_CAP_MS = 60_000
const POST_REPLAY_GRACE_MS = 1_500

export class SessionIdleTracker {
  private debounceTimer: ReturnType<typeof setTimeout> | null = null
  private lastWorkingAt = 0
  private wasWorking = false
  private settleUntil = 0
  private awaitingReplaySince = 0
  /** Сервер шлёт состояния жизненного цикла (`UserPromptSubmit`/`Stop`).
   *  Влияет ТОЛЬКО на то, сколько ждать подтверждения эвристического простоя:
   *  считать, что раз пришёл хоть один хук, то придёт и хук завершения витка,
   *  нельзя — в поле это неверно. */
  private hookSeen = false
  /** The person stopped the running turn. Work the console still shows after
   *  that is the end of the same turn; only a new one is told of again: the one
   *  the transcript begins after the stop, the one the CLI's own event opens
   *  once this one was idle, or the one after this one has settled. `typed`:
   *  by a key of the console, which a panel or an editor there can take for
   *  itself; an answer that ends the turn says so. */
  private stop: { idle: boolean; written: boolean; typed: boolean } | null = null

  constructor(private onIdle: (rawTitle: string, status: 'completed' | 'interrupted') => void) {}

  /** The person stopped the turn: its end is no news to them. */
  stopped(typed = false): void {
    if (!this.wasWorking) return
    this.stop ??= { idle: false, written: false, typed }
    if (!typed) this.stop.typed = false
  }

  /** Typed in the console: Ctrl+C and Escape stop the turn there. */
  typed(data: string): void {
    if (data.includes('\x03') || data === '\x1b') this.stopped(true)
  }

  /** What the transcript says of the turns. A message that waited for the stop
   *  begins its turn with no idle between; the message of the stopped turn can
   *  come later than the person's Stop, but not later than the written one. */
  read({ stopped, started, finished }: TurnBounds): void {
    if (stopped) this.stopped()
    else if (finished && this.stop?.typed) this.stop = null
    if (stopped && this.stop) this.stop.written = true
    if (started && (this.stop?.written || this.stop?.idle)) this.stop = null
  }

  /** Call on every socket (re)open — starts a window during which an idle
   *  transition won't fire a toast (covers the attach-replay blip). */
  armSettle(): void {
    this.settleUntil = Date.now() + SETTLE_MS
    this.awaitingReplaySince = Date.now()
  }

  /** Реплей закрыт сервером — снять «ждём реплей» и дать грацию на хвост. */
  noteReplayComplete(): void {
    this.awaitingReplaySince = 0
    this.settleUntil = Math.max(this.settleUntil, Date.now() + POST_REPLAY_GRACE_MS)
  }

  private settleActive(): boolean {
    if (Date.now() < this.settleUntil) return true
    return (
      this.awaitingReplaySince > 0
      && Date.now() - this.awaitingReplaySince < SETTLE_HARD_CAP_MS
    )
  }

  /**
   *  `hookDriven` — состояние пришло из хука жизненного цикла CLI, а не из
   *  эвристики заголовка OSC.
   *
   *  BR-23: оба вида состояний шли сюда неразличимо, а трекер не знает границ
   *  витка. Простой OSC-мигание «работает → простаивает» посреди оркестрации
   *  Agent Teams снова разрешало тост, и до ЕДИНСТВЕННОГО `Stop` главного витка
   *  успевало накопиться несколько «Session finished». Поэтому как только
   *  сервер показал, что умеет хуки, виток закрывает ТОЛЬКО хук: эвристический
   *  простой по-прежнему отслеживается, но тоста не даёт.
   */
  track(rawTitle: string | undefined, isWorking: boolean, hookDriven = false): void {
    if (hookDriven) this.hookSeen = true
    if (isWorking) {
      if (hookDriven && this.stop?.idle) this.stop = null
      this.lastWorkingAt = Date.now()
      this.wasWorking = true
      if (this.debounceTimer) { clearTimeout(this.debounceTimer); this.debounceTimer = null }
      return
    }
    if (!this.wasWorking) return
    if (this.stop) this.stop.idle = true
    // Хук завершения авторитетен — ждём обычный debounce. Эвристический простой
    // на сервере с хуками обязан ПОДТВЕРДИТЬСЯ: любое возвращение в работу
    // сбрасывает таймер выше, поэтому мигание внутри витка тоста не даёт.
    const wait = this.hookSeen && !hookDriven ? OSC_CONFIRM_MS : DEBOUNCE_MS
    if (this.debounceTimer) clearTimeout(this.debounceTimer)
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null
      if (!this.wasWorking) return
      this.wasWorking = false // consume the working spell either way
      const status = this.stop ? 'interrupted' : 'completed'
      this.stop = null
      if (this.settleActive()) return // attach-replay blip — not a real turn
      if (Date.now() - this.lastWorkingAt > RECENT_WORK_WINDOW_MS) return
      this.onIdle(rawTitle ?? '', status)
    }, wait)
  }

  /** Снять висящий debounce при закрытии таба/сессии: иначе таймер стрелял
   *  тостом «Session finished» для уже закрытого таба (клик вёл в никуда). */
  dispose(): void {
    if (this.debounceTimer) { clearTimeout(this.debounceTimer); this.debounceTimer = null }
    this.wasWorking = false
    this.stop = null
  }
}
