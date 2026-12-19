// Live (Dec 19): someone in the room asked a question the talk's materials can't answer.
// speech-service sends question_asked to us (the controller) once when the question is heard and
// again, with the same question_id, when its AI answer settles. When `forward` is true we ask the
// talk's paired teammates on Telegram. A teammate's reply in that chat is an ordinary message, so
// the existing intake (src/bot.ts) turns it into a teammate note and it reaches the lens.
//
// Fact boundary (T9): the teammates get the question as heard and nothing else. Never deck facts,
// never the answer the lens shows. This module does not import the prep path.
import type { Api } from 'grammy'
import { copy } from './copy.ts'
import type { Store } from './store.ts'

/** At most one forward per session this often, so a burst of questions doesn't flood the team.
 *  A question held back waits and goes out when the window opens (the lens already said "asked your team"). */
export const FORWARD_EVERY_MS = 10_000
/** The question as Telegram shows it, at most this long. */
export const QUESTION_MAX_CHARS = 300
/** Forwarded question ids remembered this many deep (a repeat of any of them does nothing). */
const KEEP_FORWARDED = 500
/** Questions waiting out FORWARD_EVERY_MS, per session, at most this many (the oldest go first). */
export const MAX_WAITING = 5

export interface QuestionOptions {
  store: Store
  /** The bot's API, or null when the bot is off (then questions are logged and skipped). */
  api: Pick<Api, 'sendMessage'> | null
  log: (line: string) => void
  /** The talk's cues.ask_team setting. speech-service already checks it; this is the backstop. */
  askTeam?: (talkId: string) => boolean
  now?: () => number
  /** Runs `fn` after `ms`; returns a cancel. Tests pass a fake. */
  schedule?: (fn: () => void, ms: number) => () => void
}

interface Waiting { key: string; questionId: string; text: string }

const realSchedule = (fn: () => void, ms: number) => {
  const t = setTimeout(fn, ms)
  t.unref?.()
  return () => clearTimeout(t)
}

/** The question as one tidy line, cut to QUESTION_MAX_CHARS. */
export function questionLine(text: string): string {
  const one = text.replace(/\s+/g, ' ').trim()
  return one.length <= QUESTION_MAX_CHARS ? one : `${one.slice(0, QUESTION_MAX_CHARS - 1).trimEnd()}…`
}

export class QuestionForwarder {
  private forwarded = new Set<string>()
  private lastForward = new Map<string, number>()
  /** Questions held back by FORWARD_EVERY_MS, sent in order as the window opens. */
  private waiting = new Map<string, Waiting[]>()
  private timers = new Map<string, () => void>()
  /** Questions forwarded, for tests and logs. */
  count = 0

  constructor(private readonly opts: QuestionOptions) {}

  /** A question_asked from speech-service. Resolves once the Telegram sends are done (tests wait on it). */
  async handle(m: Record<string, unknown>): Promise<void> {
    const { log } = this.opts
    if (m.type !== 'question_asked' || m.forward !== true) return
    const sessionId = typeof m.session_id === 'string' ? m.session_id : ''
    const questionId = typeof m.question_id === 'string' ? m.question_id : ''
    const text = typeof m.text === 'string' ? questionLine(m.text) : ''
    if (!sessionId || !questionId || !text) return log(`[question] ${questionId || '?'} for ${sessionId || '?'} dropped: missing fields`)
    const key = `${sessionId}:${questionId}`
    if (this.forwarded.has(key)) return // sent already: the same question again does nothing
    if (!this.team(sessionId, questionId)) return
    const now = (this.opts.now ?? Date.now)()
    const last = this.lastForward.get(sessionId)
    if (last !== undefined && now - last < FORWARD_EVERY_MS) {
      // The lens already says "asked your team": hold it and send it as the window opens, never drop it.
      const queue = this.waiting.get(sessionId) ?? []
      if (queue.some(w => w.key === key)) return
      if (queue.length >= MAX_WAITING) return log(`[question] ${questionId} not forwarded: ${MAX_WAITING} questions already waiting`)
      queue.push({ key, questionId, text })
      this.waiting.set(sessionId, queue)
      log(`[question] ${questionId} waiting: another went out ${Math.round((now - last) / 1000)} s ago`)
      this.wake(sessionId, last + FORWARD_EVERY_MS - now)
      return
    }
    await this.send(sessionId, questionId, key, text, now)
  }

  /** Cancel pending sends (service stop). */
  stop() {
    for (const cancel of this.timers.values()) cancel()
    this.timers.clear()
    this.waiting.clear()
  }

  /** The teammates to ask, or null (logged) when the question can't go out now. */
  private team(sessionId: string, questionId: string) {
    const { store, log } = this.opts
    const skip = (why: string) => {
      log(`[question] ${questionId}${why === 'no live pitch' ? ` for ${sessionId}` : ''} not forwarded: ${why}`)
      return null
    }
    const session = store.getSession(sessionId)
    if (!session || session.state !== 'live') return skip('no live pitch')
    if (this.opts.askTeam && !this.opts.askTeam(session.talk_id)) return skip('asking the team is off')
    if (!this.opts.api) return skip('the bot is off')
    // The talk's paired teammates, never the speaker's own account.
    const speaker = store.speakerLink(session.talk_id)?.telegram_user_id
    const team = store.listPairings(session.talk_id).filter(p => p.revoked_at === null && p.telegram_user_id !== speaker)
    if (!team.length) return skip('no teammate is paired')
    return { session, team, api: this.opts.api }
  }

  private wake(sessionId: string, ms: number) {
    if (this.timers.has(sessionId)) return
    const schedule = this.opts.schedule ?? realSchedule
    this.timers.set(
      sessionId,
      schedule(() => {
        this.timers.delete(sessionId)
        void this.next(sessionId).catch(err => this.opts.log(`[question] failed: ${err instanceof Error ? err.message : String(err)}`))
      }, Math.max(0, ms)),
    )
  }

  /** The window opened: send the oldest waiting question still unsent, and wait again for the rest. */
  private async next(sessionId: string) {
    const queue = this.waiting.get(sessionId) ?? []
    let w = queue.shift()
    while (w && this.forwarded.has(w.key)) w = queue.shift() // a repeat already sent it
    if (!queue.length) this.waiting.delete(sessionId)
    if (!w) return
    const now = (this.opts.now ?? Date.now)()
    const last = this.lastForward.get(sessionId)
    if (last !== undefined && now - last < FORWARD_EVERY_MS) {
      queue.unshift(w)
      this.waiting.set(sessionId, queue)
      return this.wake(sessionId, last + FORWARD_EVERY_MS - now)
    }
    if (queue.length) this.wake(sessionId, FORWARD_EVERY_MS)
    await this.send(sessionId, w.questionId, w.key, w.text, now)
  }

  private async send(sessionId: string, questionId: string, key: string, text: string, now: number) {
    const { store, log } = this.opts
    // Checked again here: a waiting question may find the pitch over or the team gone.
    const ok = this.team(sessionId, questionId)
    if (!ok) return
    const { session, team, api } = ok
    // Claimed before any await, so a repeat arriving mid-send can't send twice.
    this.forwarded.add(key)
    while (this.forwarded.size > KEEP_FORWARDED) this.forwarded.delete(this.forwarded.values().next().value!)
    this.lastForward.set(sessionId, now)
    this.count++
    // The question is for whoever wears the glasses (the lens shows the reply), else the teammate's presenter.
    const wearerId = store.getTalk(session.talk_id)?.wearer_presenter_id
    const wearer = wearerId ? store.getPresenter(wearerId)?.name : undefined
    let sent = 0
    for (const p of team) {
      const presenter = wearer ?? store.getPresenter(p.recipient_presenter_id)?.name ?? 'the presenter'
      try {
        // Never retried: a failed send may have gone through.
        await api.sendMessage(p.chat_id, copy.questionForTeam(presenter, text))
        sent++
      } catch (err) {
        log(`[question] ${questionId} to user ${p.telegram_user_id} failed: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
    log(`[question] ${questionId} in ${sessionId} sent to ${sent} of ${team.length} teammate(s)`)
  }
}
