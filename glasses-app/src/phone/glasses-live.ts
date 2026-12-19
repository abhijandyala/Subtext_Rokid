// The glasses live screen (#/glasses/<talkId>, docs/rokid/phone-app-plan.md sections 5 and 6a): a mirror
// of the Rokid lens, the time, the links, Hide / Show cue and End. It polls notes-service twice a second
// with a cursor; every lens message speech-service sent the glasses comes back here as a copy and runs
// through the G2 SessionModel (glasses-state.ts). After End it waits for the review, then opens it.
import { normalizeSettings } from '../contract/settings'
import { ApiError, type GlassesPoll, type PhoneApi } from './api'
import { h, render } from './dom'
import { startProblem } from './glasses-start'
import { clockRowText, deviceLine, elapsedMs, endPressed, GlassesMirror, NEW_TRACK, questionCard, trackLive, type LiveScreen, type LiveTrack } from './glasses-state'
import { glassesHero } from './hero'
import { lensClasses, lensTimer, linesFor, START_SHOW_MS, timerCorner } from './lens-settings'
import { clock, clockRow, ensureLiveStyles, stage, statusChip, timeLeft } from './live'
import { lensCorner, lensPreview } from './look'
import { contentIn, fadeIn } from './motion'
import { actions, emptyState, iconButton, note, oneLiner, page, primaryButton, screenTitle, sheet, textButton, topBar, type Kid } from './ui'

const POLL_MS = 500
/** How long End is held before it ends the pitch. */
export const HOLD_MS = 600

export interface GlassesLiveContext {
  api: PhoneApi
  go(hash: string): void
}

/** A hold-to-confirm button: press and hold HOLD_MS. A keyboard press asks for a second press instead. */
function holdButton(label: string, onConfirm: () => void) {
  const fill = h('span', { class: 'ph-hold-fill', 'aria-hidden': 'true' })
  const text = h('span', null, label)
  const b = h('button', { type: 'button', class: 'danger lv-end ph-hold' }, fill, text)
  let t: ReturnType<typeof setTimeout> | null = null
  let armed = false
  const cancel = () => {
    if (t) clearTimeout(t)
    t = null
    b.classList.remove('holding')
  }
  b.addEventListener('pointerdown', e => {
    if (b.disabled) return
    e.preventDefault()
    b.classList.add('holding')
    t = setTimeout(() => (cancel(), onConfirm()), HOLD_MS)
  })
  for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) b.addEventListener(ev, cancel)
  b.addEventListener('contextmenu', e => e.preventDefault())
  b.addEventListener('click', e => {
    if (e.detail !== 0) return // a pointer: the hold decides
    if (armed) return void onConfirm()
    armed = true
    text.textContent = 'Press again to end'
    setTimeout(() => ((armed = false), (text.textContent = label)), 4000)
  })
  return b
}

export async function glassesLiveScreen(main: HTMLElement, c: GlassesLiveContext, talkId: string) {
  ensureLiveStyles()
  const [talk, doc] = await Promise.all([c.api.talk(talkId), c.api.talkSettings(talkId).catch(() => null)])
  const settings = normalizeSettings(doc?.settings)
  const mirror = new GlassesMirror(settings)
  const startPath = `#/talk/${encodeURIComponent(talkId)}/start`
  let track: LiveTrack = NEW_TRACK
  let screen: LiveScreen | null = null
  let last: GlassesPoll | null = null
  let laptopDown = false
  let shownKey = ''
  let lensKey = ''
  let lensCue: string | null = null
  /** Hide was the last thing pressed here: a blank lens says so. */
  let hiddenHere = false

  const lensWrap = h('div')
  // A blank lens (no cue yet, or hidden): the glasses instead, and one line.
  const idleLine = h('p', { class: 'lv-idle-line' })
  const idle = h('div', { class: 'lv-idle' }, glassesHero({ size: 'large' }), idleLine)
  const clockEl = h('div', { class: 'lv-clock' })
  const left = h('div', { class: 'lv-left' })
  const chip = statusChip()
  const problem = h('div', { class: 'lv-problem' })
  // The latest question someone asked, and its answer (question_asked, Dec 19).
  const question = h('div', { class: 'lv-q', role: 'status', 'aria-live': 'polite' })
  let questionKey = ''
  let questionId = ''
  const msg = note('')
  msg.setAttribute('role', 'alert')

  /** The whole screen: back to Start, [status], the middle, the sheet. */
  // The first one comes in with the navigation (motion.ts); later states (starting → live → ending) are
  // drawn in place, so the sheet doesn't slide up again: its content cross-fades instead.
  let shownOnce = false
  const show = (o: { chip?: boolean; middle: Kid; sheet: Kid[] }) => {
    const panel = sheet(...o.sheet)
    render(main, page(topBar({ back: startPath, backLabel: talk.title, actions: o.chip ? [chip.el] : [] }), o.middle, panel))
    if (shownOnce) contentIn(panel)
    shownOnce = true
  }
  const hero = (status?: 'ok' | 'warn' | 'off') => glassesHero({ size: 'large', status: status ?? null })

  async function lens(action: 'hide' | 'show') {
    // The mirror follows at once; the glasses get it through the laptop.
    if (action === 'hide') mirror.hide(Date.now())
    else mirror.show(Date.now())
    hiddenHere = action === 'hide'
    drawLens()
    msg.textContent = ''
    try {
      await c.api.lensAction(talkId, action)
    } catch (err) {
      msg.textContent = err instanceof ApiError ? `Didn’t reach the glasses: ${err.message}` : 'Didn’t reach the glasses.'
    }
  }

  async function end() {
    track = endPressed(track, Date.now())
    msg.textContent = ''
    try {
      await c.api.endGlasses(talkId)
    } catch (err) {
      // 409: it already ended (or never ran); the poll shows which.
      if (!(err instanceof ApiError && err.status === 409)) msg.textContent = err instanceof ApiError ? err.message : 'Couldn’t reach the laptop. Try again.'
    }
    void poll()
  }

  async function retryStart(b: HTMLButtonElement) {
    b.disabled = true
    msg.textContent = ''
    try {
      await c.api.startGlasses(talkId)
      track = NEW_TRACK
      shownKey = ''
      void poll()
    } catch (err) {
      b.disabled = false
      msg.textContent = startProblem(err)
    }
  }

  function drawLens() {
    const lines = linesFor(mirror.view(), settings, screen?.kind === 'live', elapsedMs(last?.run, Date.now()) < START_SHOW_MS)
    const blank = !lines.label && !lines.cue && !lines.mate && !lines.status
    if (lines.cue) hiddenHere = false
    idleLine.textContent = hiddenHere ? 'Cue hidden.' : 'Cues show at your pauses.'
    const swapped = lensWrap.hidden !== blank
    lensWrap.hidden = blank
    idle.hidden = !blank
    if (swapped) fadeIn(blank ? idle : lensWrap, 180) // the glasses ↔ the lens: a cross-fade, no slide
    const key = JSON.stringify(lines)
    if (key === lensKey) return
    // A new cue types itself in, as on the lens; a redraw of the same one doesn't.
    const newCue = !!lines.cue && lines.cue !== lensCue
    lensKey = key
    lensCue = lines.cue ?? null
    const box = lensPreview(lines, { size: 'hero', type: newCue })
    box.className += ` ${lensClasses(settings)}`
    render(lensWrap, box)
    drawCorner()
  }

  /** The clock in the lens corner (lens.timer), as the glasses tick it: updated in place every draw. */
  function drawCorner() {
    const glass = lensWrap.querySelector('.lens-glass')
    if (!glass) return
    const t = lensTimer(mirror.clock(Date.now()), settings)
    const el = glass.querySelector<HTMLElement>('.lens-timer')
    if (!t) return void el?.remove()
    if (!el) return void glass.append(lensCorner(t, timerCorner(settings)))
    if (el.textContent !== t.text) el.textContent = t.text
    el.classList.toggle('over', t.over)
    el.setAttribute('aria-label', `Timer ${t.text}`)
  }

  /** The question card: what was asked, the answer the lens shows, and where it came from. */
  function drawQuestion() {
    const q = mirror.question()
    const card = q ? questionCard(q, settings, Date.now()) : null
    const key = q && card ? JSON.stringify([q.id, q.text, card]) : ''
    if (key === questionKey) return
    // A new question fades in; its answer arriving later just fills in.
    const fresh = !!q && q.id !== questionId
    questionKey = key
    questionId = q?.id ?? ''
    if (!q || !card) return void render(question)
    render(
      question,
      h('div', { class: 'lv-q-head' }, q.speaker === 'wearer' ? 'You asked' : 'Question'),
      h('p', { class: 'lv-q-text' }, `“${q.text}”`),
      card.answer && h('p', { class: 'lv-q-answer' }, card.answer),
      h('p', { class: `lv-q-note ${card.tone}` }, card.note),
    )
    if (fresh) fadeIn(question, 180)
  }

  function drawLive(s: Extract<LiveScreen, { kind: 'live' }>) {
    const now = Date.now()
    // The pitch clock from speech-service when it has sent one (it knows Q&A); before that, wall time.
    const pc = mirror.clock(now)
    const ms = elapsedMs(last?.run, now)
    const tl = pc ? clockRowText(pc, clock) : (({ text, over }) => ({ big: clock(ms), sub: text, over }))(timeLeft(talk.time_limit_s, ms))
    clockEl.textContent = tl.big
    left.textContent = tl.sub
    clockEl.classList.toggle('over', tl.over)
    const dev = deviceLine(last?.device ?? null)
    const detail = [
      `Glasses ${s.glasses === 'ok' ? `connected${dev ? ` (${dev})` : ''}` : s.glasses === 'lost' ? 'lost' : 'reconnecting…'}`,
      `Cue server ${s.server ? 'connected' : 'unreachable'}`,
      `Laptop ${laptopDown ? 'unreachable · retrying' : 'connected'}`,
    ].join(' · ')
    const [text, tone] =
      s.glasses === 'lost' ? (['Glasses lost', 'danger'] as const)
      : laptopDown ? (['Laptop offline', 'warn'] as const)
      : !s.server ? (['Cues paused', 'warn'] as const)
      : s.glasses === 'reconnecting' ? (['Reconnecting', 'warn'] as const)
      : (['Live', 'ok'] as const)
    chip.set(text, tone, detail)
    render(
      problem,
      // Two quick taps close Subtext (Rokid's back). Opening it again within a minute rejoins the pitch.
      s.glasses === 'lost' ? note('Say “Hi Rokid, open Subtext” to carry on, or End.', 'danger')
      : laptopDown ? note('Retrying…', 'warn')
      : !s.server ? note('Cues pause until it’s back.', 'warn')
      : s.glasses === 'reconnecting' ? note('Still running. If Subtext closed, open it again.', 'warn')
      : null,
    )
    drawLens()
    drawCorner()
    drawQuestion()
  }

  function draw() {
    if (!screen) return
    const s = screen
    // Replace this entry, so Back from the review goes to Start instead of bouncing back here.
    if (s.kind === 'review') return void location.replace(`#/review/${encodeURIComponent(s.sessionId)}`)
    // Rebuild the screen only when its kind changes; the live parts update in place.
    const key = s.kind === 'start_failed' ? `${s.kind}:${s.error}` : s.kind
    if (key !== shownKey) {
      shownKey = key
      lensKey = ''
      lensCue = null
      questionKey = ''
      questionId = ''
      render(question)
      switch (s.kind) {
        case 'idle':
          show({
            middle: hero(last?.connected ? 'ok' : 'off'),
            sheet: [screenTitle('Nothing running'), actions(primaryButton('Start', () => c.go(startPath)), textButton('Past pitches', () => c.go('#/live')))],
          })
          break
        case 'starting':
          show({ middle: hero('warn'), sheet: [screenTitle('Starting…'), oneLiner('Waiting for the glasses’ mic.'), msg] })
          break
        case 'start_failed': {
          const again = primaryButton('Try again', () => void retryStart(again))
          show({ middle: hero('warn'), sheet: [emptyState({ title: 'Didn’t start', line: s.error }), msg, actions(again)] })
          break
        }
        case 'live':
          show({
            chip: true,
            middle: stage(lensWrap, idle),
            sheet: [
              problem,
              // Hide / Show sit by the clock; End sits apart and needs a hold.
              clockRow(clockEl, left, iconButton('EyeOff', 'Hide cue', () => void lens('hide')), iconButton('Eye', 'Show cue', () => void lens('show'))),
              question,
              msg,
              holdButton('Hold to end', () => void end()),
            ],
          })
          break
        case 'ending':
          show({ middle: hero(), sheet: [screenTitle('Building your review'), oneLiner('It opens here by itself.'), msg] })
          break
        case 'review_late':
          show({
            middle: hero('warn'),
            sheet: [
              emptyState({ title: 'Review not ready', line: 'Long pitches take a little longer.' }),
              msg,
              actions(
                primaryButton('Check again', () => ((track = { ...track, endingSince: Date.now() }), (shownKey = ''), void poll())),
                textButton('Past pitches', () => c.go('#/live')),
              ),
            ],
          })
          break
      }
    }
    if (s.kind === 'live') drawLive(s)
  }

  const here = location.hash
  const alive = () => location.hash === here && main.isConnected
  let busy = false
  let offlineShown = false
  async function poll(): Promise<void> {
    if (busy || !alive()) return
    busy = true
    try {
      let p = await c.api.talkGlasses(talkId, mirror.since)
      // Another session, or the laptop restarted its buffer: read it again from the start.
      if (!mirror.apply(p, Date.now())) {
        p = await c.api.talkGlasses(talkId, mirror.since)
        mirror.apply(p, Date.now())
      }
      laptopDown = false
      last = p
      const r = trackLive(track, p, talkId, Date.now())
      track = r.track
      screen = r.screen
    } catch {
      laptopDown = true
      // Before the first answer there's nothing to show but this (drawn once, not on every retry, so the
      // glasses keep turning and the sheet doesn't slide in again twice a second).
      if (!screen && !offlineShown) {
        offlineShown = true
        show({ middle: hero('warn'), sheet: [emptyState({ title: 'Laptop offline', line: 'Retrying…' })] })
      }
    } finally {
      busy = false
    }
    if (alive()) draw()
  }

  show({ middle: hero(), sheet: [screenTitle('Connecting…')] })
  await poll()
  const timer = setInterval(() => {
    if (!alive()) return clearInterval(timer)
    mirror.tick(Date.now())
    void poll()
  }, POLL_MS)
}
