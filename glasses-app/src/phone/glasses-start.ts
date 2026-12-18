// The Start tab in a plain browser (docs/rokid/phone-app-plan.md 5 #1b and 6a): it asks the laptop every
// 2 s whether the Rokid glasses are connected. Connected → Start (notes-service relays device_start through
// speech-service) and the glasses live screen. Not connected → how to connect, in one line.
// Rehearse on this device stays as a quiet second choice where the browser allows the microphone (localhost).
// Layout (DESIGN.md): the turning glasses with one status pill under them, then the sheet: a short title,
// one line, the one Start button. The glasses stay put across the 2 s polls; only the pill and sheet change.
import { normalizeSettings, type SubtextSettings } from '../contract/settings'
import { settingsSaved } from './settings-tab'
import { ApiError, type GlassesView, type Talk } from './api'
import { h, render } from './dom'
import { startState, type StartState } from './glasses-state'
import { glassesHero } from './hero'
import { icon } from './icons'
import { contentIn, fadeIn } from './motion'
import type { PrepContext } from './prep-screens'
import { presetLabel } from './settings-model'
import { actions, emptyState, note, oneLiner, pill, primaryButton, screenTitle, sheet, textButton, type Kid } from './ui'

const POLL_MS = 2000
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`

/** Why POST /glasses/start was refused, in words. */
export function startProblem(err: unknown): string {
  if (!(err instanceof ApiError)) return 'Couldn’t start. Try again.'
  const code = err.body?.code
  if (code === 'no_glasses') return 'The glasses aren’t connected. Open Subtext on them.'
  if (code === 'busy') return 'A pitch is already running. End it first.'
  if (code === 'offline') return 'Cue server unreachable. Check the laptop’s internet.'
  return err.message
}

// ── shared with start-tab.ts (the G2 path) ─────────────────────────────────────

/** The Start screen's frame: glasses + a status slot, then the sheet. setStatus/setSheet swap only those. */
export function startLayout(body: HTMLElement) {
  ensureStartStyles()
  const status = h('div', { class: 'st-status' })
  const panel = sheet()
  body.replaceChildren(h('div', { class: 'st-top' }, glassesHero({ size: 'large' }), status), panel)
  // The first fill comes in with the screen; a later change of state (looking → ready) cross-fades in place.
  let filled = false
  return {
    setStatus: (el: Kid) => {
      const before = status.textContent
      render(status, el)
      if (filled && status.textContent !== before) fadeIn(status.firstElementChild)
    },
    setSheet: (...kids: Kid[]) => {
      render(panel, kids)
      if (filled) contentIn(panel)
      filled = true
    },
  }
}

/** "11 points · 4 min" (+ the glasses' settings, once known). */
export function talkMeta(c: PrepContext, settings?: SubtextSettings | null): string {
  const points = c.prep.prep?.sections.reduce((n, s) => n + s.points.length, 0) ?? 0
  const limit = c.talk.time_limit_s
  return [points ? plural(points, 'point') : 'No points yet', limit ? `${Math.round(limit / 60)} min` : 'No time limit', settings && presetLabel(settings), settings?.locked && 'locked'].filter(Boolean).join(' · ')
}

/** Facts that disagree are left out of cues: a small amber link to settle them (or nothing). */
export function unsettledFlag(c: PrepContext): HTMLElement | null {
  const n = c.prep.unresolved
  if (n <= 0) return null
  return h('a', { class: 'st-flag', href: `#/talk/${encodeURIComponent(c.talk.talk_id)}/conflicts?from=start` }, pill(`${plural(n, 'fact')} to settle`, 'warn'), icon('ChevronRight', 14))
}

/** The one safety line: the mic records; what's recorded is a tap away. Start goes straight to the glasses
 *  (no Before you start screen), so this is the only reminder to tell the room: keep it. */
export function privacyFoot(talk: Talk): HTMLElement {
  return h('p', { class: 'st-foot' }, 'The mic records. Tell the room. ', h('a', { href: `#/talk/${encodeURIComponent(talk.talk_id)}/before-start?from=start` }, 'What’s recorded'))
}

/** A full-width green link (the screen's one main action, when it goes somewhere). */
export function primaryLink(label: string, href: string, live = false): HTMLAnchorElement {
  return h('a', { class: 'ui-primary-link st-link', href }, live && h('span', { class: 'st-live-dot' }), label)
}

/** The Start button (class st-go, its label in .st-go-label so it can say "Starting…"). */
export function startButton(label: string, onclick?: (b: HTMLButtonElement) => void, disabled = false): HTMLButtonElement {
  const b = primaryButton(h('span', { class: 'st-go-label' }, label), undefined, { disabled })
  b.classList.add('st-go')
  if (onclick) b.addEventListener('click', () => onclick(b))
  return b
}
export const setGoLabel = (b: HTMLButtonElement, label: string) => void (b.querySelector('.st-go-label')!.textContent = label)

// ── the Rokid Start tab ─────────────────────────────────────────────────────────

export function glassesStart(body: HTMLElement, c: PrepContext) {
  const g = c.glasses
  const talk = c.talk
  const livePath = `#/glasses/${encodeURIComponent(talk.talk_id)}`
  const ui = startLayout(body)
  const wrap = body.querySelector('.st-top')!.parentElement!

  // A rehearsal on this device is running: its Live screen.
  if (g.running()) {
    ui.setStatus(null) // the title says it
    ui.setSheet(screenTitle('Rehearsal running'), oneLiner('On this device’s mic. End it from Live.'), primaryLink('Open Live', '#/live', true))
    return
  }

  const msg = note('', 'warn')
  msg.classList.add('st-msg')
  let settings: SubtextSettings | null = null
  let shown = ''
  let starting = false

  async function start(btn: HTMLButtonElement) {
    starting = true
    btn.disabled = true
    setGoLabel(btn, 'Starting…')
    msg.textContent = ''
    try {
      await settingsSaved()
      await c.api.startGlasses(talk.talk_id)
      c.go(livePath)
    } catch (err) {
      starting = false
      btn.disabled = false
      setGoLabel(btn, 'Start')
      msg.textContent = startProblem(err)
      void tick()
    }
  }

  /** Rehearse on this device: this talk first, then the old Start (this device's microphone). */
  function rehearseButton() {
    if (!window.isSecureContext) return null // the phone's browser blocks the mic here; rehearse on the laptop
    const b = textButton('Rehearse on this device', async () => {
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

  const meta = () => oneLiner(talkMeta(c, settings))
  const retry = () => ((shown = ''), void tick())

  function draw(st: StartState | null) {
    switch (st?.kind) {
      case undefined:
        ui.setStatus(null)
        return ui.setSheet(screenTitle('Looking for glasses…'), meta(), actions(startButton('Start', undefined, true)), privacyFoot(talk))
      case 'ready': {
        const battery = typeof st.device?.battery === 'number' ? ` · ${Math.round(st.device.battery)}%` : ''
        ui.setStatus(pill(`Glasses ready${battery}`, 'ok'))
        return ui.setSheet(
          screenTitle('Ready to pitch'),
          oneLiner('On the glasses: tap once to hide a cue.'),
          meta(),
          (unsettledFlag(c) || st.oldBuild) && h('div', { class: 'st-flags' }, unsettledFlag(c), st.oldBuild && pill('Old glasses app · ignores lens settings', 'warn')),
          msg,
          actions(startButton('Start', b => void start(b)), rehearseButton()),
          privacyFoot(talk),
        )
      }
      case 'not_connected':
        ui.setStatus(null) // the title says it
        return ui.setSheet(screenTitle('Connect the glasses'), oneLiner('Say “Hi Rokid, open Subtext”.'), unsettledFlag(c) && h('div', { class: 'st-flags' }, unsettledFlag(c)), msg, actions(startButton('Start', undefined, true), rehearseButton()), privacyFoot(talk))
      case 'running':
        ui.setStatus(null)
        return ui.setSheet(screenTitle('This pitch is live'), oneLiner('End it from Live.'), primaryLink('Open Live', livePath, true))
      case 'busy':
        ui.setStatus(null)
        return ui.setSheet(screenTitle('Another pitch is live'), oneLiner('One at a time. End it first.'), primaryLink('Open it', `#/glasses/${encodeURIComponent(st.run.talk_id)}`))
      case 'server_offline':
        ui.setStatus(null) // the sheet says it
        return ui.setSheet(
          st.configured
            ? emptyState({ title: 'Cue server offline', line: 'Check the laptop’s internet.', action: { label: 'Try again', onclick: retry } })
            : emptyState({ title: 'No cue server set', line: 'Set NOTES_PREP_URL in notes-service.', action: { label: 'Try again', onclick: retry } }),
          msg,
          actions(rehearseButton()),
        )
      case 'laptop_offline':
        ui.setStatus(null)
        return ui.setSheet(emptyState({ title: 'Laptop offline', line: 'Check the laptop is on and on this Wi-Fi.', action: { label: 'Try again', onclick: retry } }))
    }
  }

  const here = location.hash
  const alive = () => location.hash === here && body.isConnected
  async function tick() {
    if (!alive() || starting) return
    const v: GlassesView | null = await c.api.glasses().catch(() => null)
    if (!alive() || starting) return
    const st = startState(v, talk.talk_id)
    // Redraw only when something changed, so the button doesn't flicker every 2 s.
    const key = JSON.stringify([st, settings && presetLabel(settings), settings?.locked, msg.textContent])
    if (key === shown) return
    shown = key
    draw(st)
  }
  draw(null)
  void settingsSaved()
    .then(() => c.api.talkSettings(talk.talk_id))
    .then(
      d => {
        settings = normalizeSettings(d.settings)
        wrap.dataset.settings = '1'
        shown = ''
        void tick()
      },
      () => {},
    )
  void tick()
  const timer = setInterval(() => (alive() ? document.visibilityState === 'visible' && void tick() : clearInterval(timer)), POLL_MS)
}

// ── styles ──────────────────────────────────────────────────────────────────────

function ensureStartStyles() {
  if (document.getElementById('ph-start-style')) return
  const style = h('style', { id: 'ph-start-style' })
  style.textContent = `
    /* Start: the glasses (a status pill under them) float above the sheet, which sits on the bottom edge. */
    .st-top { flex: 1; display: flex; flex-direction: column; justify-content: center; min-height: 240px; }
    .st-status { display: flex; align-items: center; justify-content: center; min-height: 28px; margin-top: -4px; }
    .st-flags { display: flex; flex-wrap: wrap; gap: 6px; }
    #phone a.st-flag { display: inline-flex; align-items: center; gap: 2px; color: var(--warn); text-decoration: none; }
    #phone a.st-link { width: 100%; box-sizing: border-box; min-height: 52px; gap: 8px; font-size: 16px; }
    .st-live-dot { width: 8px; height: 8px; border-radius: 50%; background: #000; animation: st-blink 1.4s ease-in-out infinite; }
    .st-msg { text-align: center; }
    .st-foot { margin: 0; text-align: center; font-size: 12px; color: var(--faint); }
    #phone .st-foot a { color: var(--muted); text-decoration: underline; text-underline-offset: 2px; }
    @keyframes st-blink { 50% { opacity: .25; } }
    @media (prefers-reduced-motion: reduce) { .st-live-dot { animation: none; } }
  `
  document.head.appendChild(style)
}
