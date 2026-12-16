// Section 3 P8: the review after End (PRD p.19). Everything links back to a
// moment ("01:14") or a source, gaps are shown as missing audio and never
// filled, teammates' notes are listed with what happened to them, and the
// speaker can copy (share) or delete it. Opening it never restarts anything.
import { ApiError, type PhoneApi, type ReviewItem, type SessionNotes, type SessionReview, type SourceRefView } from './api'
import { h, render } from './dom'
import { doneBar } from './done'
import { clock } from './live'
import { reviewMetrics, type Fillers, type Metrics } from './metrics'
import { normalizeSettings } from '../contract/settings'

export interface ReviewContext {
  api: PhoneApi
  go(hash: string): void
  /** Pace and fillers (Rokid plan 5 #6): the plain-browser phone only; the G2 app's review stays as it was. */
  metrics?: boolean
}

const SPEAKER: Record<string, string> = { wearer: 'You', other: 'Someone else', uncertain: 'Not sure who' }
const NOTE_STATE: Record<string, string> = {
  received: 'received',
  pending: 'waiting',
  delivered: 'on the glasses',
  shown: 'shown',
  hidden: 'shown, then hidden',
  spoken: 'said',
  withdrawn: 'withdrawn',
  expired: 'not shown',
  rejected: 'not delivered',
}

/** Rokid Step 5: the review leads with what pitch judges look at. speech-service sends a wrong figure
 *  inside missed_points, worded `You said "…" at mm:ss; <ref> says …` (speech-service/src/review/review.ts,
 *  contradictions); the rest are points or figures that weren't said. This splits them. */
export function splitMissed(items: ReviewItem[]): { wrongNumbers: ReviewItem[]; missed: ReviewItem[] } {
  const wrong = (i: ReviewItem) => /^You said "/.test(i.text)
  return { wrongNumbers: items.filter(wrong), missed: items.filter(i => !wrong(i)) }
}

/** Transcript and gaps in time order, as plain text (what Copy shares). */
export function transcriptText(r: SessionReview): string {
  const rows = [
    ...r.transcript.map(l => ({ at: l.start_ms, text: `${clock(l.start_ms)} ${SPEAKER[l.speaker] ?? l.speaker}: ${l.text}` })),
    ...r.gaps.map(g => ({ at: g.from_ms, text: `${clock(g.from_ms)}–${clock(g.to_ms)} [audio missing]` })),
  ].sort((a, b) => a.at - b.at)
  return rows.map(x => x.text).join('\n')
}

export async function reviewScreen(main: HTMLElement, c: ReviewContext, sessionId: string, at: number | null) {
  const [r, notes] = await Promise.all([c.api.review(sessionId), c.api.sessionNotes(sessionId).catch(err => (err instanceof ApiError && err.status === 404 ? null : Promise.reject(err)))])
  if (!notes && r.pending) {
    render(main, h('a', { href: '#/live', class: 'ph-back' }, '‹ Live'), h('h1', null, 'Review'), h('div', { class: 'ph-card' }, 'This talk isn’t on this phone (it was deleted, or never reached the service).'))
    return
  }
  const talkId = notes?.session.talk_id ?? null
  const talk = talkId ? await c.api.talk(talkId).catch(() => null) : null
  const started = notes ? new Date(notes.session.started_at) : null
  const ended = notes?.session.ended_at ? new Date(notes.session.ended_at) : null
  const head = [
    h('a', { href: '#/live', class: 'ph-back' }, '‹ Live'),
    h('h1', null, 'Review'),
    h('p', { class: 'ph-muted' }, [talk?.title, started?.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }), started && ended ? clock(ended.getTime() - started.getTime()) : notes?.session.state === 'live' ? 'still running' : null].filter(Boolean).join(' · ')),
  ]
  if (r.pending || !r.review) {
    render(main, ...head, h('div', { class: 'ph-card' }, 'The review isn’t ready yet. It appears here when the assistant sends it.'), notesSection(notes), actions(c, sessionId, null, notes))
    const here = location.hash
    setTimeout(() => location.hash === here && main.isConnected && void reviewScreen(main, c, sessionId, at), 2000)
    return
  }
  const rv = r.review
  const settings = c.metrics && talkId ? normalizeSettings((await c.api.talkSettings(talkId).catch(() => null))?.settings) : null
  const metrics = settings ? reviewMetrics(rv, settings) : null
  const momentLink = (ms?: number) => (ms === undefined ? null : h('a', { class: 'ph-time', href: `#/review/${encodeURIComponent(sessionId)}?at=${ms}` }, clock(ms)))
  const sourceLink = (s: SourceRefView) => (talkId ? h('a', { class: 'ph-source', href: `#/talk/${encodeURIComponent(talkId)}/source/${encodeURIComponent(s.source_id)}?at=${encodeURIComponent(s.ref)}` }, s.ref) : h('span', { class: 'ph-muted' }, s.ref))
  const items = (title: string, list: ReviewItem[], empty: string) =>
    h(
      'section',
      { class: 'ph-card' },
      h('h2', null, title),
      list.length ? h('ul', { class: 'ph-items' }, list.map(i => h('li', null, momentLink(i.at_ms), ' ', i.text, i.sources.length > 0 && h('span', { class: 'ph-chips' }, i.sources.map(sourceLink))))) : h('p', { class: 'ph-muted' }, empty),
    )
  const lines = [
    ...rv.transcript.map(l => ({ at: l.start_ms, el: h('li', { class: `ph-line ${l.speaker}`, 'data-ms': String(l.start_ms) }, h('span', { class: 'ph-time' }, clock(l.start_ms)), h('span', { class: 'ph-who' }, SPEAKER[l.speaker] ?? l.speaker), h('span', null, l.text)) })),
    ...rv.gaps.map(g => ({ at: g.from_ms, el: h('li', { class: 'ph-line gap', 'data-ms': String(g.from_ms) }, h('span', { class: 'ph-time' }, clock(g.from_ms)), h('span', { class: 'ph-who' }, 'Audio missing'), h('span', { class: 'ph-muted' }, `${clock(g.from_ms)}–${clock(g.to_ms)}: nothing was heard (${g.reason.replace(/_/g, ' ')}). Not filled in from your script.`)) })),
  ].sort((a, b) => a.at - b.at)
  const { wrongNumbers, missed } = splitMissed(rv.review.missed_points)
  render(
    main,
    ...head,
    r.simulated && h('div', { class: 'ph-sim' }, 'SIMULATED REVIEW · from the stand-in assistant, until Adhvik’s service is connected'),
    h(
      'section',
      { class: 'ph-card' },
      h('h2', null, 'Time per section'),
      rv.review.pacing.length
        ? h('table', { class: 'ph-table' }, h('tbody', null, rv.review.pacing.map(p => h('tr', null, h('td', null, p.title), h('td', null, p.planned_s ? `${clock(p.actual_s * 1000)} of ${clock(p.planned_s * 1000)}` : clock(p.actual_s * 1000)), h('td', { class: p.planned_s && Math.round(p.actual_s) > p.planned_s ? 'ph-res no' : 'ph-muted' }, p.actual_s === 0 ? 'not reached' : p.planned_s ? (Math.round(p.actual_s) > p.planned_s ? 'over' : 'in time') : 'no plan')))))
        : h('p', { class: 'ph-muted' }, 'No sections timed.'),
    ),
    metrics && metricsCard(metrics),
    items('Questions you answered', rv.review.answered_questions, 'No questions were asked.'),
    items('Questions left open', rv.review.open_questions, 'None.'),
    items('Numbers you got wrong', wrongNumbers, 'None: every number you said matched your deck.'),
    items('Points you missed', missed, 'None: you covered everything in your deck.'),
    items('What went well', rv.review.strengths, 'Nothing noted yet.'),
    h('section', { class: 'ph-card' }, h('h2', null, 'Transcript'), lines.length ? h('ol', { class: 'ph-transcript' }, lines.map(l => l.el)) : h('p', { class: 'ph-muted' }, 'Nothing was transcribed.')),
    notesSection(notes),
    actions(c, sessionId, rv, notes),
    doneBar(async () => c.go('#/')),
  )
  if (at !== null) {
    const all = [...main.querySelectorAll<HTMLElement>('.ph-line')]
    const target = all.filter(x => Number(x.dataset.ms) <= at).at(-1) ?? all[0]
    target?.classList.add('ph-here')
    target?.scrollIntoView({ block: 'center' })
  }
}

const VERDICT = { slow: 'slow', ok: 'in range', fast: 'fast' } as const

/** Pace per section and fillers a minute, against the talk's pace target. Only with a transcript. */
function metricsCard(m: Metrics) {
  const fillers = (title: string, f: Fillers) =>
    h('tr', null, h('td', null, title), h('td', null, `${f.perMin} / min`), h('td', { class: 'ph-muted' }, f.counts.length ? f.counts.map(x => `${x.word} ${x.n}`).join(' · ') : 'none heard'))
  return h(
    'section',
    { class: 'ph-card' },
    h('h2', null, 'Pace and fillers'),
    h(
      'p',
      { class: 'ph-flat' },
      m.wpm === null ? 'Too short to time.' : h('span', null, h('strong', { class: m.verdict === 'ok' ? 'ph-ok-text' : 'ph-warn-strong' }, `${m.wpm} words a minute`), ` · ${VERDICT[m.verdict!]} (target ${m.target.min}–${m.target.max})`),
    ),
    m.sections.length > 0 &&
      h(
        'table',
        { class: 'ph-table' },
        h(
          'tbody',
          null,
          m.sections.map(sec => h('tr', null, h('td', null, sec.title), h('td', null, sec.wpm === null ? '–' : `${sec.wpm} wpm`), h('td', { class: sec.verdict && sec.verdict !== 'ok' ? 'ph-res no' : 'ph-muted' }, sec.verdict ? VERDICT[sec.verdict] : 'too short'))),
        ),
      ),
    h('table', { class: 'ph-table' }, h('tbody', null, fillers('Sounds (um, uh)', m.sounds), fillers('Filler words', m.fillerWords))),
    h('p', { class: 'ph-muted' }, 'About 12 fillers a minute lowered ratings in a study; 5 a minute didn’t. Sections are timed end to end from your first word.'),
  )
}

function notesSection(notes: SessionNotes | null) {
  // Teammates' notes are off the main path (Rokid Step 5): only when some were sent.
  if (!notes || !notes.notes.length) return null
  return h(
    'section',
    { class: 'ph-card' },
    h('h2', null, 'Teammates’ notes'),
    notes.notes.length
      ? h(
          'ul',
          { class: 'ph-items' },
          notes.notes.map(n => h('li', null, h('strong', null, `${n.sender} · `), n.text, h('span', { class: 'ph-muted' }, ` · ${NOTE_STATE[n.state] ?? n.state}${n.revision > 1 ? ` · edited ${n.revision - 1}×` : ''}`))),
        )
      : h('p', { class: 'ph-muted' }, 'No notes from teammates.'),
  )
}

function actions(c: ReviewContext, sessionId: string, rv: SessionReview | null, notes: SessionNotes | null) {
  const msg = h('p', { class: 'ph-muted', role: 'status' })
  const manual = h('div')
  const copy = rv
    ? h(
        'button',
        {
          onclick: async () => {
            const text = transcriptText(rv)
            if (await copyText(text)) return void (msg.textContent = 'Transcript copied. It’s yours to share; nothing was sent anywhere.')
            // This WebView won't copy: show it selected, so a long-press can.
            const box = h('textarea', { rows: 8, readOnly: true }, text)
            render(manual, box)
            box.focus()
            box.select()
            msg.textContent = 'This screen can’t copy by itself. The transcript is selected above: long-press to copy.'
          },
        },
        'Copy transcript',
      )
    : null
  const nav = navigator as Navigator & { share?: (d: { title?: string; text?: string }) => Promise<void> }
  const share =
    rv && typeof nav.share === 'function'
      ? h(
          'button',
          {
            onclick: () =>
              nav.share!({ title: 'Talk transcript', text: transcriptText(rv) }).then(
                () => (msg.textContent = 'Shared.'),
                () => (msg.textContent = 'Not shared.'),
              ),
          },
          'Share…',
        )
      : null
  let armed = false
  const del = h('button', { class: 'danger' }, 'Delete this talk’s record')
  del.addEventListener('click', async () => {
    if (notes?.session.state === 'live') return void (msg.textContent = 'End the talk first.')
    if (!armed) {
      armed = true
      del.textContent = 'Tap again to delete'
      msg.textContent = 'This removes the transcript, the review and the teammates’ notes for this talk. It can’t be undone.'
      return
    }
    try {
      await c.api.deleteSession(sessionId)
      c.go('#/live')
    } catch (err) {
      msg.textContent = err instanceof ApiError ? err.message : 'Couldn’t delete it.'
    }
  })
  const notion = rv ? notionButton(c.api, `/sessions/${encodeURIComponent(sessionId)}/notion`, 'Save debrief to Notion', msg) : null
  return h('section', { class: 'ph-card' }, h('div', { class: 'ph-btns' }, copy, share), notion && h('div', { class: 'ph-btns' }, notion), manual, msg, h('div', { class: 'ph-btns ph-danger-zone' }, del))
}

/** P12: a "Save to Notion" button that shows only when the laptop has Notion set up. Never automatic. */
export function notionButton(api: { call<T>(method: string, path: string, body?: unknown): Promise<T> }, path: string, label: string, msg: HTMLElement) {
  const b = h('button', { class: 'ph-hidden' }, label)
  void api.call<{ configured: boolean }>('GET', '/notion').then(r => r.configured && b.classList.remove('ph-hidden'), () => {})
  b.addEventListener('click', async () => {
    b.disabled = true
    msg.textContent = 'Saving to Notion…'
    try {
      const page = await api.call<{ url: string }>('POST', path)
      render(msg, 'Saved to Notion. ', page.url ? h('a', { href: page.url, target: '_blank', rel: 'noopener' }, 'Open it') : null)
    } catch (err) {
      msg.textContent = err instanceof ApiError ? err.message : 'Couldn’t save to Notion.'
    } finally {
      b.disabled = false
    }
  })
  return b
}

/** The clipboard API, then the older copy command that more WebViews allow. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    /* try the older way */
  }
  try {
    const ta = h('textarea', { style: 'position:fixed;opacity:0' }, text)
    document.body.appendChild(ta)
    ta.select()
    const ok = document.execCommand('copy')
    ta.remove()
    return ok
  } catch {
    return false
  }
}
