// Section 3 P7: before Start, the live screen, and End.
// The glasses session itself is main.ts's (section 1); this screen starts and
// ends it and shows its state twice a second. Nothing here touches the lens.
import type { PhoneApi, SessionSummary, Talk } from './api'
import { h, render } from './dom'
import { typeIn } from './look'
import { fadeIn } from './motion'
import { g2Lens, type LensMirror } from './g2-lens'
import { glassesHero } from './hero'
import { actions, emptyState, list, note, oneLiner, page, primaryButton, row, screenTitle, sheet, topBar, type Kid, type Tone } from './ui'

export interface LiveStatus {
  running: boolean
  sessionId: string | null
  elapsedMs: number
  micSource: 'glasses' | 'phone'
  levelDbfs: number
  /** 'listening', 'mic_disconnected', or 'off' when nothing runs. */
  mic: string
  /** Link to the assistant's service. */
  gateway: string
  /** Telegram notes relay. */
  notes: string
  lastNote: string
  cue: string | null
  mate: string | null
  /** What the lens's status line says about a problem ("Mic disconnected", "Reconnecting"). */
  problem: string | null
}

export interface SessionControl {
  running(): boolean
  start(): Promise<void>
  end(): Promise<string | null>
  status(): LiveStatus
  reconnectMic(): Promise<boolean>
}

export interface LiveContext {
  api: PhoneApi
  go(hash: string): void
  glassesTalkId: string
  session: SessionControl | null
  /** Rehearse mode: a plain browser tab, so this device's microphone, and the cues on the Live screen. */
  rehearse?: boolean
  /** Rehearse mode: the real lens contents, drawn as the simulator draws them. */
  lensMirror?: LensMirror
}

const SEEN = (talkId: string) => `phone.before-start.${talkId}`
export const clock = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000))
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
}
function seenNotice(talkId: string): boolean {
  try {
    return localStorage.getItem(SEEN(talkId)) === '1'
  } catch {
    return false
  }
}
function markSeen(talkId: string) {
  try {
    localStorage.setItem(SEEN(talkId), '1')
  } catch {
    /* fine: the notice shows again next time */
  }
}

/** Start from the outline: the first time for a talk, the notice comes first (PRD p.19, p.23). */
export async function startTalk(c: LiveContext, talkId: string, noticeShown = false): Promise<string | null> {
  if (noticeShown) markSeen(talkId)
  if (!seenNotice(talkId)) {
    c.go(`#/talk/${encodeURIComponent(talkId)}/before-start`)
    return null
  }
  await c.session?.start()
  if (c.session?.running()) {
    c.go('#/live')
    return null
  }
  if (c.rehearse && !c.session) return 'Couldn’t start here.'
  return 'Couldn’t start: the assistant link isn’t connected yet. Try again in a moment.'
}


// ── shared pieces of the live screens (this file and glasses-live.ts) ─────────

/** The live screens' own styles (injected once): the lens as the focal element, the clock row, End. */
export function ensureLiveStyles(): void {
  if (typeof document === 'undefined' || document.getElementById('ph-live-style')) return
  const style = document.createElement('style')
  style.id = 'ph-live-style'
  style.textContent = LIVE_CSS
  document.head.appendChild(style)
}

/** A status pill in the top bar that folds out one line of detail (glasses, cue server, laptop). */
export function statusChip() {
  ensureLiveStyles()
  const dot = h('span', { class: 'ui-pill ok' })
  const detail = h('p', { class: 'lv-chip-detail' })
  const el = h('details', { class: 'lv-chip' }, h('summary', { title: 'Status details' }, dot), detail)
  return {
    el,
    set(text: string, tone: Tone, more: Kid) {
      dot.className = `ui-pill ${tone}`
      dot.textContent = text
      render(detail, more)
    },
  }
}

/** The middle of a live screen: the lens (or the glasses, when the lens is blank), centred. */
export const stage = (...kids: Kid[]) => (ensureLiveStyles(), h('div', { class: 'lv-stage' }, kids))

/** The clock row in the sheet: the time big, one muted line, and icon buttons on the right. */
export const clockRow = (clockEl: HTMLElement, sub: HTMLElement, ...buttons: Kid[]) => h('div', { class: 'lv-clockrow' }, h('div', { class: 'lv-clockcol' }, clockEl, sub), h('div', { class: 'lv-iconbtns' }, buttons))

/** "02:31 left" or "00:25 over" (and whether it's over), against a limit in seconds. */
export function timeLeft(limitS: number | null | undefined, ms: number): { text: string; over: boolean } {
  if (!limitS) return { text: 'No time limit', over: false }
  return ms / 1000 <= limitS ? { text: `${clock(limitS * 1000 - ms)} left`, over: false } : { text: `${clock(ms - limitS * 1000)} over`, over: true }
}

// ── before the first Start: what's recorded ──────────────────────────────────

/** What is recorded and where it goes: shown before the first Start of each talk. */
export function beforeStartScreen(main: HTMLElement, c: LiveContext, talk: Talk, from: 'material' | 'outline' | 'start' = 'start') {
  const msg = note('')
  const start = primaryButton('Start now', async () => {
    start.disabled = true
    // Starting waits for the microphone, which can take several seconds: say so.
    start.textContent = 'Starting…'
    msg.className = 'ui-note'
    msg.textContent = c.rehearse ? 'Allow the microphone if the browser asks.' : 'Turning on the glasses’ mic…'
    markSeen(talk.talk_id)
    const err = await startTalk(c, talk.talk_id)
    if (err) {
      start.disabled = false
      start.textContent = 'Start now'
      msg.className = 'ui-note danger'
      msg.textContent = err
    }
  })
  render(
    main,
    page(
      topBar({ back: `#/talk/${encodeURIComponent(talk.talk_id)}/${from}`, backLabel: { material: 'Deck', outline: 'What it learned', start: 'Start' }[from] }),
      glassesHero({ size: 'large' }),
      sheet(
        screenTitle('Before you start'),
        oneLiner('Tell the room a transcript is being made.'),
        list(
          row({ title: c.rehearse ? 'This device listens' : 'The glasses listen', sub: 'Deepgram transcribes · audio isn’t saved' }),
          row({ title: 'The AI follows along', sub: 'OpenAI · not used for training' }),
          row({ title: 'Your laptop keeps the transcript', sub: 'Review, copy or delete it after End' }),
        ),
        h(
          'details',
          { class: 'lv-more' },
          h('summary', null, 'More about privacy'),
          h('p', null, 'Audio streams to the assistant service on your laptop and on to Deepgram to be transcribed. Neither saves the audio: Deepgram keeps it only while transcribing.'),
          h('p', null, 'The words, as text, go to the AI service (OpenAI, or Claude if chosen) to follow your talk against your material. They aren’t used for training; the provider may keep them up to 30 days for abuse checks.'),
          h('p', null, 'Your material (the text read from your sources, and your corrections) went to the same services when you added it, so they can prompt you.'),
          h('p', null, 'The transcript is here under Review after you press End. It isn’t shared with anyone else unless you share it.'),
          h('p', null, 'Teammates on Telegram see only the notes they send and what happened to them.'),
        ),
        msg,
        actions(start),
      ),
    ),
  )
}

// ── #/live: rehearsal on this device, or past pitches ────────────────────────

/** The live screen while a talk runs; past talks when it doesn't. */
export async function liveScreen(main: HTMLElement, c: LiveContext) {
  const talk = await c.api.talk(c.glassesTalkId).catch(() => null)
  const s = c.session
  const startPath = `#/talk/${encodeURIComponent(c.glassesTalkId)}/start`
  if (!s || !s.running()) {
    const sessions = await c.api.sessions(c.glassesTalkId).catch(() => [] as SessionSummary[])
    render(
      main,
      page(
        topBar({ back: '#/', backLabel: 'Pitches' }),
        glassesHero({ size: 'large' }),
        sheet(
          screenTitle('Past pitches'),
          sessions.length ? pastTalks(sessions) : emptyState({ title: 'None yet', line: 'Reviews show up here after End.' }),
          actions(h('a', { class: 'ui-primary-link lv-wide', href: startPath }, `Start “${talk?.title ?? c.glassesTalkId}”`)),
        ),
      ),
    )
    return
  }
  ensureLiveStyles()
  const clockEl = h('div', { class: 'lv-clock' })
  const left = h('div', { class: 'lv-left' })
  const chip = statusChip()
  const problem = h('div', { class: 'lv-problem' })
  const meter = h('div', { class: 'lv-meter', 'aria-hidden': 'true' }, h('div'))
  // The lens, as the glasses show it: a new cue types itself in, like on the G2.
  const lensCue = h('div', { class: 'lens-cue' })
  const lensMate = h('div', { class: 'lens-mate' })
  const lensStatus = h('div', { class: 'lens-status' })
  const lensNote = h('div', { class: 'lens-caption' })
  const lens = h('div', { class: 'lens hero' }, h('div', { class: 'lens-glass' }, lensCue, lensMate, lensStatus), lensNote)
  // No cue yet: the glasses, and one line.
  const idle = h('div', { class: 'lv-idle' }, glassesHero({ size: 'large' }), h('p', { class: 'lv-idle-line' }, 'Cues show at your pauses.'))
  let shownCue: string | null | undefined
  let stopTyping = () => {}
  let endArmed = false
  const end = h('button', { type: 'button', class: 'danger lv-end' }, h('span', null, 'End'))
  const endText = end.lastChild as HTMLElement
  end.addEventListener('click', async () => {
    if (!endArmed) {
      endArmed = true
      endText.textContent = 'Tap again to end'
      setTimeout(() => ((endArmed = false), (endText.textContent = 'End')), 4000)
      return
    }
    end.disabled = true
    const id = await s.end()
    c.go(id ? `#/review/${encodeURIComponent(id)}` : '#/')
  })
  const reconnect = primaryButton('Reconnect mic', async () => {
    reconnect.disabled = true
    reconnect.textContent = 'Reconnecting…'
    await s.reconnectMic().catch(() => false)
    reconnect.disabled = false
    reconnect.textContent = 'Reconnect mic'
  })
  render(
    main,
    page(
      topBar({ back: '#/', backLabel: 'Pitches', actions: [chip.el] }),
      stage(c.lensMirror ? g2Lens(c.lensMirror) : [lens, idle]),
      sheet(problem, clockRow(clockEl, left), meter, end),
    ),
  )

  const draw = () => {
    const st = s.status()
    if (!st.running) return void c.go(st.sessionId ? `#/review/${encodeURIComponent(st.sessionId)}` : '#/')
    clockEl.textContent = clock(st.elapsedMs)
    const tl = timeLeft(talk?.time_limit_s, st.elapsedMs)
    left.textContent = tl.text
    clockEl.classList.toggle('over', tl.over)
    const micOk = st.mic === 'listening'
    const mic = micOk ? `Mic: ${c.rehearse ? 'this device' : st.micSource === 'phone' ? 'phone' : 'glasses'}` : 'Mic disconnected'
    chip.set(
      st.problem ?? (st.gateway !== 'open' ? 'Reconnecting' : c.rehearse ? 'Rehearsal' : 'Live'),
      st.problem ? 'danger' : st.gateway !== 'open' ? 'warn' : 'ok',
      [mic, `Assistant ${st.gateway === 'open' ? 'connected' : 'reconnecting…'}`, `Telegram notes ${st.notes === 'open' ? 'on' : st.notes === 'off' ? 'off' : st.notes}`].join(' · '),
    )
    render(
      problem,
      st.mic === 'mic_disconnected' && [note(c.rehearse ? 'No sound. Allow the mic in the address bar.' : 'Nothing heard · the gap is marked.', 'danger'), reconnect],
    )
    ;(meter.firstChild as HTMLElement).style.width = `${Math.max(0, Math.min(100, ((st.levelDbfs + 60) / 60) * 100))}%`
    if (st.cue !== shownCue) {
      shownCue = st.cue
      stopTyping()
      stopTyping = st.cue ? typeIn(lensCue, st.cue) : ((lensCue.textContent = ''), () => {})
    }
    lensStatus.textContent = st.cue ? 'Listening' : ''
    lensMate.textContent = st.mate ?? ''
    lensNote.textContent = st.lastNote && st.lastNote !== st.mate ? `Last note · ${st.lastNote}` : ''
    lensNote.hidden = !lensNote.textContent
    const blank = !st.cue && !st.mate
    const swapped = lens.hidden !== blank
    lens.hidden = blank
    idle.hidden = !blank
    if (swapped) fadeIn(blank ? idle : lens, 180) // the glasses ↔ the lens: a cross-fade, no slide
  }
  draw()
  const here = location.hash
  const timer = setInterval(() => (location.hash === here && main.isConnected ? draw() : clearInterval(timer)), 500)
}

function pastTalks(sessions: SessionSummary[]) {
  return list(
    sessions.map(x => {
      const started = new Date(x.started_at)
      // Live for hours means it was never ended; ended over 10 minutes ago without a review means none is coming.
      const abandoned = !x.ended_at && Date.now() - started.getTime() > 6 * 3_600_000
      const late = abandoned || (!!x.ended_at && Date.now() - new Date(x.ended_at).getTime() > 10 * 60_000)
      const dur = x.ended_at ? clock(new Date(x.ended_at).getTime() - started.getTime()) : abandoned ? 'never ended' : 'running'
      return row({
        href: `#/review/${encodeURIComponent(x.session_id)}`,
        title: started.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }),
        sub: [dur, x.notes ? `${x.notes} note${x.notes === 1 ? '' : 's'}` : null, x.review ? 'review ready' : late ? 'no review' : 'no review yet'].filter(Boolean).join(' · '),
      })
    }),
  )
}

const LIVE_CSS = `
  .lv-stage { flex: 1; display: grid; align-content: center; padding: 8px 20px 20px; min-height: 0; }
  .lv-stage > [hidden] { display: none !important; }
  .lv-idle { display: grid; justify-items: center; gap: 4px; }
  .lv-idle-line { margin: 0; font-size: 14px; color: var(--muted, #8b938d); text-align: center; }
  /* The lens: black glass, green text, like the glasses. */
  .lv-stage .lens { background: #000; border: 1px solid rgba(77,255,136,0.22); border-radius: 24px; box-shadow: 0 0 60px -24px rgba(77,255,136,0.45); }
  .lv-stage .lens::before, .lv-stage .lens::after { display: none; }
  .lv-stage .lens .lens-glass { min-height: 200px; padding: 26px 22px; display: flex; flex-direction: column; justify-content: center; }
  .lv-stage .lens .lens-cue { font-size: 24px; line-height: 1.3; }
  .lv-stage .lens.lz-large .lens-cue { font-size: 27px; } .lv-stage .lens.lz-xl .lens-cue { font-size: 31px; }
  .lv-stage .lens .lens-timer { top: 12px; right: 18px; font-size: 13px; } .lv-stage .lens .lens-timer.over { font-size: 15px; } .lv-stage .lens .lens-timer.at-bottom { top: auto; bottom: 12px; }
  .lv-stage .lens .lens-caption { border-top-color: rgba(77,255,136,0.1); }
  .lv-stage .g2-label { display: none; }
  .lv-stage .g2-bar { justify-content: center; }

  .lv-clockrow { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
  .lv-clockcol { display: grid; gap: 2px; }
  .lv-clock { font-size: 44px; line-height: 1; font-weight: 500; letter-spacing: -0.04em; font-variant-numeric: tabular-nums; color: var(--text, #f2f5f3); }
  .lv-clock.over { color: var(--danger, #ff8f85); }
  .lv-left { font-size: 14px; color: var(--muted, #8b938d); font-variant-numeric: tabular-nums; }
  .lv-iconbtns { display: flex; gap: 10px; }
  #phone .lv-iconbtns .ui-icon { width: 52px; height: 52px; background: var(--surface-2, #151917); }
  #phone .lv-iconbtns .ui-icon:active { background: rgba(77,255,136,0.14); color: var(--hud, #4dff88); }
  .lv-meter { height: 3px; border-radius: 2px; background: rgba(255,255,255,0.08); overflow: hidden; margin-top: -4px; }
  .lv-meter > div { height: 100%; width: 0; background: var(--hud, #4dff88); transition: width 120ms linear; }
  /* The latest question (glasses live screen): what was asked, the answer the lens shows, where it came from. */
  .lv-q { display: grid; gap: 4px; padding: 12px 14px; border-radius: 16px; background: var(--surface-2, #151917); border: 1px solid rgba(255,255,255,0.06); }
  .lv-q:empty { display: none; }
  .lv-q-head { font-size: 11px; font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase; color: var(--muted, #8b938d); }
  .lv-q p { margin: 0; overflow: hidden; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow-wrap: anywhere; }
  .lv-q-text { font-size: 15px; line-height: 1.35; color: var(--text, #f2f5f3); }
  .lv-q-answer { font-size: 16px; line-height: 1.35; font-weight: 600; color: var(--hud, #4dff88); }
  .lv-q-note { font-size: 13px; color: var(--muted, #8b938d); }
  .lv-q-note.wait::after { content: ''; display: inline-block; width: 6px; height: 6px; margin-left: 6px; border-radius: 50%; background: var(--hud, #4dff88); vertical-align: middle; animation: ph-pulse 1.6s ease-in-out infinite; }
  .lv-problem { display: grid; gap: 10px; }
  .lv-problem:empty { display: none; }

  /* End: a red outline pill, apart from everything else. */
  #phone .ph-main button.lv-end { position: relative; overflow: hidden; width: 100%; min-height: 54px; border-radius: 999px; background: rgba(255,143,133,0.08);
    border: 1px solid rgba(255,143,133,0.4); color: var(--danger, #ff8f85); font-size: 16px; font-weight: 600; display: inline-flex; align-items: center; justify-content: center; gap: 8px; box-shadow: none; }
  #phone .ph-main button.lv-end > :not(.ph-hold-fill) { position: relative; }

  /* The status pill that folds out a line. */
  .lv-chip { position: relative; }
  .lv-chip > summary { list-style: none; cursor: pointer; display: flex; align-items: center; min-height: 40px; }
  .lv-chip > summary::-webkit-details-marker { display: none; }
  .lv-chip-detail { position: absolute; right: 0; top: 44px; z-index: 5; width: max-content; max-width: 250px; margin: 0; padding: 10px 12px; border-radius: 14px;
    background: var(--surface-2, #151917); border: 1px solid rgba(255,255,255,0.08); font-size: 13px; line-height: 1.45; color: var(--muted, #8b938d);
    transform-origin: top right; /* it pops from the chip (motion.ts installFolds) */ }

  .lv-more summary { font-size: 14px; color: var(--muted, #8b938d); cursor: pointer; }
  .lv-more p { font-size: 13px; line-height: 1.5; color: var(--muted, #8b938d); margin: 8px 0 0; }
  #phone a.lv-wide { width: 100%; box-sizing: border-box; min-height: 52px; }
`
