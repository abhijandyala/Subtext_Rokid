// The Start tab in a plain browser (docs/rokid/phone-app-plan.md 5 #1b and 6a): it asks the laptop every
// 2 s whether the Rokid glasses are connected. Connected → "Start on the glasses" (notes-service relays
// device_start through speech-service) and the glasses live screen. Not connected → how to connect.
// Rehearse on this device stays as a second choice where the browser allows the microphone (localhost).
import { normalizeSettings, type SubtextSettings } from '../contract/settings'
import { settingsSaved } from './settings-tab'
import { ApiError, type GlassesView } from './api'
import { h, render } from './dom'
import { deviceLine, startState, type StartState } from './glasses-state'
import { icon } from './icons'
import type { PrepContext } from './prep-screens'
import { settingsLine } from './settings-model'

const POLL_MS = 2000
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`

/** Why POST /glasses/start was refused, in words. */
export function startProblem(err: unknown): string {
  if (!(err instanceof ApiError)) return 'Couldn’t start. Try again.'
  const code = err.body?.code
  if (code === 'no_glasses') return 'The glasses aren’t connected. Open Subtext on them and wait for Ready.'
  if (code === 'busy') return 'A pitch is already running on the glasses. End it first.'
  if (code === 'offline') return 'Cue server unreachable. Check the laptop’s internet, then try again.'
  return err.message
}

export function glassesStart(body: HTMLElement, c: PrepContext) {
  const g = c.glasses
  const talk = c.talk
  const path = `#/talk/${encodeURIComponent(talk.talk_id)}`
  const livePath = `#/glasses/${encodeURIComponent(talk.talk_id)}`

  // A rehearsal on this device is running: its Live screen, as before.
  if (g.running()) {
    body.replaceChildren(h('div', { class: 'ph-go' }, h('a', { class: 'ph-orb live', href: '#/live' }, h('span', { class: 'ph-orb-dot' }), h('span', null, 'Live')), h('p', { class: 'ph-start-meta' }, 'A rehearsal is running on this device. Open Live to see the cues and End it.')))
    return
  }

  const top = h('div', { class: 'ph-grid' }, h('p', { class: 'ph-muted ph-center-text' }, 'Looking for the glasses…'))
  const msg = h('p', { class: 'ph-start-msg warn', role: 'status' })
  let settings: SubtextSettings | null = null
  let shown = ''
  let starting = false

  const points = c.prep.prep?.sections.reduce((n, s) => n + s.points.length, 0) ?? 0
  const limit = talk.time_limit_s
  const unsettled = c.prep.unresolved
  body.replaceChildren(
    top,
    h(
      'div',
      { class: 'ph-go ph-go-meta' },
      h('p', { class: 'ph-start-meta' }, [points ? plural(points, 'point') : 'No points yet', limit ? `${Math.round(limit / 60)} min` : 'no time limit', plural(talk.presenters.length, 'presenter')].join(' · ')),
      unsettled > 0 && h('p', { class: 'ph-start-msg warn' }, `${plural(unsettled, 'fact')} unsettled, left out of cues. `, h('a', { href: `${path}/conflicts` }, 'Settle')),
      msg,
    ),
    h('p', { class: 'ph-start-privacy' }, 'The mic listens and a transcript is made. Tell the room. ', h('a', { href: `${path}/before-start` }, 'What’s recorded ›')),
  )

  async function start(btn: HTMLButtonElement) {
    starting = true
    btn.disabled = true
    btn.lastElementChild!.textContent = 'Starting…'
    msg.textContent = ''
    try {
      await settingsSaved()
      await c.api.startGlasses(talk.talk_id)
      c.go(livePath)
    } catch (err) {
      starting = false
      btn.disabled = false
      btn.lastElementChild!.textContent = 'Start on the glasses'
      msg.textContent = startProblem(err)
      void tick()
    }
  }

  /** Rehearse on this device: this talk first, then the old Start (this device's microphone). */
  function rehearseButton() {
    if (!window.isSecureContext) return h('p', { class: 'ph-muted ph-center-text' }, 'Rehearse works on the laptop (localhost), where the browser allows the mic.')
    const b = h('button', { class: 'ph-wide' }, icon('Mic'), 'Rehearse on this device')
    b.addEventListener('click', async () => {
      if (talk.talk_id !== g.talkId && !g.pick?.(talk)) return void (msg.textContent = 'Couldn’t switch to this pitch here.')
      b.disabled = true
      msg.textContent = ''
      const problem = await g.start(true)
      if (problem) {
        b.disabled = false
        msg.textContent = problem
      }
    })
    return b
  }

  function draw(st: StartState) {
    const orb = (enabled: boolean) => {
      const b = h('button', { class: 'ph-orb' }, icon('Glasses', 30), h('span', null, 'Start on the glasses'))
      b.disabled = !enabled
      if (enabled) b.addEventListener('click', () => void start(b))
      return b
    }
    const line = settings ? settingsLine(settings) : null
    const retry = () => h('button', { class: 'ph-small', onclick: () => ((shown = ''), void tick()) }, icon('RefreshCw', 14), 'Retry')
    switch (st.kind) {
      case 'ready':
        return render(
          top,
          h(
            'div',
            { class: 'ph-go' },
            h('p', { class: 'ph-start-mode' }, h('span', { class: 'ph-live-dot' }), 'Glasses connected'),
            orb(true),
            h('p', { class: 'ph-start-meta' }, [deviceLine(st.device), line].filter(Boolean).join(' · ')),
            st.oldBuild && h('p', { class: 'ph-start-msg warn' }, 'These glasses ignore lens settings · update the agent'),
          ),
          rehearseButton(),
        )
      case 'running':
        return render(top, h('div', { class: 'ph-go' }, h('a', { class: 'ph-orb live', href: livePath }, h('span', { class: 'ph-orb-dot' }), h('span', null, 'Live')), h('p', { class: 'ph-start-meta' }, 'This pitch is running on the glasses. Open Live to see the lens and End it.')))
      case 'busy':
        return render(top, h('div', { class: 'ph-card' }, h('strong', null, 'Another pitch is running on the glasses.'), h('p', { class: 'ph-muted' }, 'One pitch at a time. End it first.'), h('a', { href: `#/glasses/${encodeURIComponent(st.run.talk_id)}` }, 'Open it ›')))
      case 'not_connected':
        return render(
          top,
          h(
            'div',
            { class: 'ph-go' },
            h('p', { class: 'ph-start-mode warn' }, icon('Glasses', 16), 'Glasses not connected'),
            orb(false),
          ),
          h(
            'section',
            { class: 'ph-card' },
            h('h2', null, 'Connect the glasses'),
            h(
              'ol',
              { class: 'ph-steps' },
              [
                ['This phone is on the laptop’s Wi-Fi', 'Done: this page comes from the laptop.', true],
                ['Say “Hi Rokid, open Subtext”', 'Wearing the glasses, with them online.', false],
                ['Wait for “Ready” on the lens', 'This screen notices in a couple of seconds.', false],
              ].map(([label, detail, done], i) => h('li', { class: `ph-step${done ? ' done' : i === 1 ? ' next' : ''}` }, h('span', { class: 'ph-step-n', 'aria-hidden': 'true' }, done ? '✓' : String(i + 1)), h('div', { class: 'ph-step-text' }, h('span', null, label as string), h('span', { class: 'ph-muted' }, detail as string)))),
            ),
          ),
          rehearseButton(),
        )
      case 'server_offline':
        return render(
          top,
          h(
            'div',
            { class: 'ph-card ph-error' },
            h('strong', null, 'Cue server unreachable'),
            h('p', { class: 'ph-muted' }, st.configured ? 'The laptop can’t reach the cue server, so the glasses can’t start. Check the laptop’s internet.' : 'The laptop has no cue server set (NOTES_PREP_URL in notes-service).'),
            h('div', null, retry()),
          ),
          rehearseButton(),
        )
      case 'laptop_offline':
        return render(top, h('div', { class: 'ph-card ph-error' }, h('strong', null, 'Can’t reach the laptop'), h('p', { class: 'ph-muted' }, 'Is notes-service running, with this phone on the same Wi-Fi?'), h('div', null, retry())))
    }
  }

  const here = location.hash
  const alive = () => location.hash === here && body.isConnected
  async function tick() {
    if (!alive() || starting) return
    const v: GlassesView | null = await c.api.glasses().catch(() => null)
    if (!alive() || starting) return
    const st = startState(v, talk.talk_id)
    // Redraw only when something changed, so the orb doesn't restart its ring every 2 s.
    const key = JSON.stringify([st, settings && settingsLine(settings)])
    if (key === shown) return
    shown = key
    draw(st)
  }
  void settingsSaved()
    .then(() => c.api.talkSettings(talk.talk_id))
    .then(
    d => ((settings = normalizeSettings(d.settings)), (shown = ''), void tick()),
    () => {},
  )
  void tick()
  const timer = setInterval(() => (alive() ? document.visibilityState === 'visible' && void tick() : clearInterval(timer)), POLL_MS)
}
