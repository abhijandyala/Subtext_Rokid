// The glasses live screen (#/glasses/<talkId>, docs/rokid/phone-app-plan.md sections 5 and 6a): a mirror
// of the Rokid lens, the time, the links, Hide / Show cue and End. It polls notes-service twice a second
// with a cursor; every lens message speech-service sent the glasses comes back here as a copy and runs
// through the G2 SessionModel (glasses-state.ts). After End it waits for the review, then opens it.
import { normalizeSettings } from '../contract/settings'
import { ApiError, type GlassesPoll, type PhoneApi, type Talk } from './api'
import { h, render } from './dom'
import { startProblem } from './glasses-start'
import { deviceLine, elapsedMs, endPressed, GlassesMirror, NEW_TRACK, trackLive, type LiveScreen, type LiveTrack } from './glasses-state'
import { icon } from './icons'
import { lensClasses, linesFor } from './lens-settings'
import { clock } from './live'
import { lensPreview } from './look'

const POLL_MS = 500
/** How long End is held before it ends the pitch. */
export const HOLD_MS = 600

export interface GlassesLiveContext {
  api: PhoneApi
  go(hash: string): void
}

function timeLeft(talk: Talk, ms: number): string {
  const limit = talk.time_limit_s
  if (!limit) return 'No time limit'
  return ms / 1000 <= limit ? `${clock(limit * 1000 - ms)} left of ${Math.round(limit / 60)} min` : `${clock(ms - limit * 1000)} over ${Math.round(limit / 60)} min`
}

/** A hold-to-confirm button: press and hold HOLD_MS. A keyboard press asks for a second press instead. */
function holdButton(label: string, onConfirm: () => void) {
  const fill = h('span', { class: 'ph-hold-fill', 'aria-hidden': 'true' })
  const text = h('span', null, label)
  const b = h('button', { class: 'danger ph-big ph-wide ph-hold' }, fill, icon('Square', 16), text)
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

  const stage = h('div', { class: 'ph-grid' })
  const lensWrap = h('div')
  const clockEl = h('div', { class: 'ph-clock' })
  const left = h('div', { class: 'ph-muted' })
  const rows = h('dl', { class: 'ph-dl' })
  const problem = h('div', { class: 'ph-grid', role: 'alert' })
  const msg = h('p', { class: 'ph-warn-text', role: 'status' })

  render(main, h('a', { href: startPath, class: 'ph-back' }, `‹ ${talk.title}`), h('h1', null, talk.title), stage)

  async function lens(action: 'hide' | 'show') {
    // The mirror follows at once; the glasses get it through the laptop.
    if (action === 'hide') mirror.hide(Date.now())
    else mirror.show(Date.now())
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
      if (!(err instanceof ApiError && err.status === 409)) msg.textContent = err instanceof ApiError ? err.message : 'Couldn’t reach the laptop to end it. Try again.'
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
    const lines = linesFor(mirror.view(), settings, screen?.kind === 'live')
    const key = JSON.stringify(lines)
    if (key === lensKey) return
    // A new cue types itself in, as on the lens; a redraw of the same one doesn't.
    const newCue = !!lines.cue && lines.cue !== lensCue
    lensKey = key
    lensCue = lines.cue ?? null
    const box = lensPreview(lines, { size: 'hero', type: newCue, caption: 'On the lens now · mirrored from the glasses' })
    box.className += ` ${lensClasses(settings)}`
    render(lensWrap, box)
  }

  function drawLive(s: Extract<LiveScreen, { kind: 'live' }>) {
    const now = Date.now()
    const ms = elapsedMs(last?.run, now)
    clockEl.textContent = clock(ms)
    left.textContent = timeLeft(talk, ms)
    const state = (ok: boolean, text: string) => h('dd', { class: ok ? 'ok' : 'warn' }, text)
    const dev = deviceLine(last?.device ?? null)
    render(
      rows,
      h('dt', null, 'Glasses'),
      state(s.glasses === 'ok', s.glasses === 'ok' ? `connected${dev ? ` · ${dev}` : ''}` : s.glasses === 'lost' ? 'lost' : 'reconnecting…'),
      h('dt', null, 'Cue server'),
      state(s.server, s.server ? 'connected' : 'unreachable'),
      h('dt', null, 'Laptop'),
      state(!laptopDown, laptopDown ? 'unreachable · retrying' : 'connected'),
    )
    render(
      problem,
      s.glasses === 'reconnecting' && h('div', { class: 'ph-card ph-warn-card' }, h('strong', null, 'Glasses reconnecting · the pitch keeps running')),
      s.glasses === 'lost' && h('div', { class: 'ph-card ph-error' }, h('strong', null, 'Lost the glasses · End now to keep the review')),
      !s.server && h('div', { class: 'ph-card ph-warn-card' }, h('strong', null, 'Cue server unreachable · cues pause until it’s back')),
    )
    drawLens()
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
      switch (s.kind) {
        case 'idle':
          render(stage, h('div', { class: 'ph-card' }, h('p', { class: 'ph-flat' }, 'Nothing is running on the glasses. ', h('a', { href: startPath }, 'Start ›'))), h('p', { class: 'ph-muted' }, h('a', { href: '#/live' }, 'Past pitches')))
          break
        case 'starting':
          render(stage, h('div', { class: 'ph-card ph-center' }, h('span', { class: 'ph-live-dot wait' }), h('strong', null, 'Waiting for the glasses…'), h('p', { class: 'ph-muted' }, 'They turn on the mic and say they’ve started. A few seconds.')), msg)
          break
        case 'start_failed': {
          const again = h('button', { class: 'primary' }, 'Try again')
          again.addEventListener('click', () => void retryStart(again))
          render(stage, h('div', { class: 'ph-card ph-error' }, h('strong', null, s.error), h('p', { class: 'ph-muted' }, 'Is Subtext open on the glasses, showing Ready?'), h('div', { class: 'ph-btns' }, again, h('button', { onclick: () => c.go(startPath) }, 'Back'))), msg)
          break
        }
        case 'live':
          render(
            stage,
            lensWrap,
            h('div', { class: 'ph-card ph-center' }, clockEl, left),
            problem,
            h('div', { class: 'ph-btns' }, h('button', { onclick: () => void lens('hide') }, icon('EyeOff'), 'Hide cue'), h('button', { onclick: () => void lens('show') }, icon('Eye'), 'Show cue')),
            msg,
            h('section', { class: 'ph-card' }, rows),
            // End sits apart from Hide / Show, and needs a hold.
            h('div', { class: 'ph-grid ph-danger-zone' }, holdButton('Hold to end', () => void end()), h('p', { class: 'ph-muted ph-center-text' }, 'The review opens here when it’s ready.')),
          )
          break
        case 'ending':
          render(stage, h('div', { class: 'ph-card ph-center' }, h('span', { class: 'ph-live-dot wait' }), h('strong', null, 'Building your review…'), h('p', { class: 'ph-muted' }, 'It opens here by itself.')), msg)
          break
        case 'review_late':
          render(
            stage,
            h(
              'div',
              { class: 'ph-card' },
              h('strong', null, 'Review not ready'),
              h('p', { class: 'ph-muted' }, 'It can take a little longer after a long pitch, or if the cue server was offline.'),
              h('div', { class: 'ph-btns' }, h('button', { class: 'primary', onclick: () => ((track = { ...track, endingSince: Date.now() }), (shownKey = ''), void poll()) }, icon('RefreshCw', 15), 'Check again'), h('button', { onclick: () => c.go('#/live') }, 'Past pitches')),
            ),
            msg,
          )
          break
      }
    }
    if (s.kind === 'live') drawLive(s)
  }

  const here = location.hash
  const alive = () => location.hash === here && main.isConnected
  let busy = false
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
      // Before the first answer there's nothing to show but this.
      if (!screen) render(stage, h('div', { class: 'ph-card ph-error' }, h('strong', null, 'Can’t reach the laptop'), h('p', { class: 'ph-muted' }, 'Retrying…')))
    } finally {
      busy = false
    }
    if (alive()) draw()
  }

  render(stage, h('p', { class: 'ph-muted' }, 'Connecting…'))
  await poll()
  const timer = setInterval(() => {
    if (!alive()) return clearInterval(timer)
    mirror.tick(Date.now())
    void poll()
  }, POLL_MS)
}
