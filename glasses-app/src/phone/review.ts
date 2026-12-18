// Section 3 P8: the review after End (PRD p.19). Everything links back to a
// moment ("01:14") or a source, gaps are shown as missing audio and never
// filled, teammates' notes are listed with what happened to them, and the
// speaker can copy (share) or delete it. Opening it never restarts anything.
import { ApiError, type PhoneApi, type ReviewItem, type SessionNotes, type SessionReview, type SourceRefView, type Talk } from './api'
import { h, render } from './dom'
import { glassesHero } from './hero'
import { icon } from './icons'
import { clock } from './live'
import { reviewMetrics, type Fillers, type Metrics } from './metrics'
import { normalizeSettings } from '../contract/settings'
import { actions, emptyState, info, note, oneLiner, overflowMenu, page, pill, primaryButton, screenTitle, sheet, textButton, topBar, type Kid, type MenuItem } from './ui'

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
  ensureReviewStyles()
  const [r, notes, notion] = await Promise.all([
    c.api.review(sessionId),
    c.api.sessionNotes(sessionId).catch(err => (err instanceof ApiError && err.status === 404 ? null : Promise.reject(err))),
    // Save to Notion shows only when the laptop has Notion set up. Never automatic.
    c.api.call<{ configured: boolean }>('GET', '/notion').then(x => !!x.configured, () => false),
  ])
  const back = topBar
  if (!notes && r.pending) {
    render(
      main,
      page(
        back({ back: '#/live', backLabel: 'Past pitches' }),
        glassesHero({ size: 'large', status: 'warn' }),
        sheet(emptyState({ title: 'Not on this phone', line: 'It was deleted, or never reached the laptop.', action: { label: 'Past pitches', href: '#/live' } })),
      ),
    )
    return
  }
  const talkId = notes?.session.talk_id ?? null
  const talk = talkId ? await c.api.talk(talkId).catch(() => null) : null
  const started = notes ? new Date(notes.session.started_at) : null
  const ended = notes?.session.ended_at ? new Date(notes.session.ended_at) : null
  /** The pitch, when, and (unless the Time tile says it) how long. */
  const meta = (o: { length?: boolean } = {}, ...extra: Kid[]) =>
    h(
      'p',
      { class: 'rv-meta' },
      [talk?.title, started?.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }), notes?.session.state === 'live' && !(started && Date.now() - started.getTime() > 6 * 3_600_000) ? 'still running' : o.length && started && ended ? clock(ended.getTime() - started.getTime()) : null].filter(Boolean).join(' · '),
      extra,
    )
  // What the ⋯ menu's actions say (copied, saved, can't delete), and the delete confirmation.
  const flash = note('')
  const manual = h('div', { class: 'rv-manual' })
  const confirm = h('div', { class: 'rv-confirm' })
  const menu = (rv: SessionReview | null) => overflowMenu(menuItems(c, sessionId, rv, notes, notion, { flash, manual, confirm }))

  // Ended a while ago and still no review: none is coming (the assistant wasn't running then). Say so, don't wait.
  // A pitch left 'live' for hours was never ended (the laptop or glasses went away mid-pitch): no review either.
  const abandoned = notes?.session.state === 'live' && !!started && Date.now() - started.getTime() > 6 * 3_600_000
  const neverCame = abandoned || (notes?.session.state === 'ended' && !!ended && Date.now() - ended.getTime() > 10 * 60_000)
  if ((r.pending || !r.review) && neverCame) {
    render(
      main,
      page(
        back({ back: '#/live', backLabel: 'Past pitches', actions: [menu(null)] }),
        glassesHero({ size: 'large' }),
        sheet(screenTitle('No review'), oneLiner(abandoned ? 'This pitch was never ended, so there’s no review.' : 'This pitch ended without one.'), meta({ length: true }), flash, confirm, notesFold(notes)),
      ),
    )
    return
  }
  if (r.pending || !r.review) {
    render(
      main,
      page(
        back({ back: '#/live', backLabel: 'Past pitches', actions: [menu(null)] }),
        glassesHero({ size: 'large' }),
        sheet(screenTitle('Building your review'), oneLiner('It opens here when it’s ready.'), meta({ length: true }), flash, confirm, notesFold(notes)),
      ),
    )
    // Ask again every 2 s; draw it once it's there.
    const here = location.hash
    const again = () =>
      setTimeout(async () => {
        if (location.hash !== here || !main.isConnected) return
        const x = await c.api.review(sessionId).catch(() => null)
        if (location.hash !== here || !main.isConnected) return
        if (x && !x.pending && x.review) void reviewScreen(main, c, sessionId, at)
        else again()
      }, 2000)
    again()
    return
  }
  const rv = r.review
  const settings = c.metrics && talkId ? normalizeSettings((await c.api.talkSettings(talkId).catch(() => null))?.settings) : null
  const metrics = settings ? reviewMetrics(rv, settings) : null
  const momentLink = (ms?: number) => (ms === undefined ? null : h('a', { class: 'ph-time', href: `#/review/${encodeURIComponent(sessionId)}?at=${ms}` }, clock(ms)))
  const sourceLink = (s: SourceRefView) => (talkId ? h('a', { class: 'ph-source', href: `#/talk/${encodeURIComponent(talkId)}/source/${encodeURIComponent(s.source_id)}?at=${encodeURIComponent(s.ref)}&from=${encodeURIComponent(`#/review/${encodeURIComponent(sessionId)}`)}` }, s.ref) : h('span', { class: 'ph-source' }, s.ref))
  const items = (title: string, list: ReviewItem[]) =>
    fold(
      title,
      list.length,
      h(
        'ul',
        { class: 'rv-items' },
        list.map(i => h('li', null, h('p', null, i.text), (i.at_ms !== undefined || i.sources.length > 0) && h('div', { class: 'rv-refs' }, momentLink(i.at_ms), i.sources.map(sourceLink)))),
      ),
    )
  const lines = [
    ...rv.transcript.map(l => ({ at: l.start_ms, el: h('li', { class: `ph-line ${l.speaker}`, 'data-ms': String(l.start_ms) }, h('span', { class: 'ph-time' }, clock(l.start_ms)), h('span', { class: 'ph-who' }, SPEAKER[l.speaker] ?? l.speaker), h('span', null, l.text)) })),
    ...rv.gaps.map(g => ({ at: g.from_ms, el: h('li', { class: 'ph-line gap', 'data-ms': String(g.from_ms) }, h('span', { class: 'ph-time' }, clock(g.from_ms)), h('span', { class: 'ph-who' }, 'Audio missing'), h('span', { class: 'ph-muted' }, `${clock(g.from_ms)}–${clock(g.to_ms)} · ${g.reason.replace(/_/g, ' ')}. Not filled in from your script.`)) })),
  ].sort((a, b) => a.at - b.at)
  const { wrongNumbers, missed } = splitMissed(rv.review.missed_points)
  const transcript = fold('Transcript', lines.length, h('ol', { class: 'ph-transcript' }, lines.map(l => l.el)))
  const totalMs = started && ended ? ended.getTime() - started.getTime() : rv.review.pacing.reduce((n, p) => n + p.actual_s, 0) * 1000
  render(
    main,
    page(
      back({ back: '#/live', backLabel: 'Past pitches', actions: [menu(rv)] }),
      glassesHero({ size: 'large' }),
      sheet(
        screenTitle('Review'),
        meta({}, r.simulated && pill('Simulated', 'warn')),
        !lines.length && note('Nothing was heard.'),
        stats(talk, rv, totalMs, metrics, wrongNumbers.length, missed.length),
        flash,
        manual,
        confirm,
        h(
          'div',
          { class: 'rv-folds' },
          items('Numbers you got wrong', wrongNumbers),
          items('Points you missed', missed),
          items('Questions left open', rv.review.open_questions),
          items('Questions you answered', rv.review.answered_questions),
          items('What went well', rv.review.strengths),
          sectionsFold(rv, metrics),
          metrics && fillersFold(metrics),
          transcript,
          notesFold(notes),
        ),
        actions(primaryButton('Done', () => c.go('#/'))),
      ),
    ),
  )
  if (at !== null) {
    const all = [...main.querySelectorAll<HTMLElement>('.ph-line')]
    const target = all.filter(x => Number(x.dataset.ms) <= at).at(-1) ?? all[0]
    if (transcript instanceof HTMLDetailsElement) transcript.open = true
    target?.classList.add('ph-here')
    target?.scrollIntoView({ block: 'center' })
  }
}

const VERDICT = { slow: 'slow', ok: 'in range', fast: 'fast' } as const

/** The three numbers the review leads with: time, pace and fillers (or, without a transcript to measure,
 *  time, wrong numbers and missed points). */
function stats(talk: Talk | null, rv: SessionReview, totalMs: number, m: Metrics | null, wrong: number, missed: number) {
  const planned = rv.review.pacing.reduce((n, p) => n + (p.planned_s ?? 0), 0)
  const limitS = talk?.time_limit_s || planned || null
  const overMs = limitS ? totalMs - limitS * 1000 : 0
  const tile = (label: string, value: string, unit: string | null, sub: Kid) => h('div', { class: 'rv-stat' }, h('span', { class: 'rv-stat-label' }, label), h('span', { class: 'rv-stat-value' }, value, unit && h('small', null, unit)), sub)
  const time = tile('Time', clock(totalMs), null, limitS ? (overMs > 0 ? pill(`${clock(overMs)} over`, 'warn') : pill('in time', 'ok')) : pill('no limit', 'neutral'))
  if (!m)
    return h(
      'div',
      { class: 'rv-stats' },
      time,
      tile('Wrong', String(wrong), wrong === 1 ? 'number' : 'numbers', wrong ? pill('check', 'warn') : pill('none', 'ok')),
      tile('Missed', String(missed), missed === 1 ? 'point' : 'points', missed ? pill('to add', 'warn') : pill('none', 'ok')),
    )
  const perMin = Math.round((m.sounds.perMin + m.fillerWords.perMin) * 10) / 10
  return h(
    'div',
    { class: 'rv-stats' },
    time,
    tile('Pace', m.wpm === null ? '–' : String(m.wpm), m.wpm === null ? null : 'wpm', m.wpm === null ? pill('too short', 'neutral') : pill(VERDICT[m.verdict!], m.verdict === 'ok' ? 'ok' : 'warn')),
    // About 12 a minute lowered ratings in a study; 5 a minute didn't (the Fillers fold says so).
    tile('Fillers', String(perMin), '/min', perMin >= 12 ? pill('high', 'warn') : perMin <= 5 ? pill('low', 'ok') : pill('some', 'neutral')),
  )
}

/** A compact section: title and count; tap to open. Nothing in it: no row at all (a list of "None" says nothing). */
function fold(title: string, count: number, body: Kid, o: { open?: boolean; badge?: string } = {}): HTMLElement | null {
  if (!count) return null
  return h(
    'details',
    { class: 'rv-fold', open: o.open || null },
    h('summary', { class: 'rv-fold-head' }, h('span', { class: 'rv-fold-title' }, title), h('span', { class: 'rv-fold-count' }, o.badge ?? String(count)), h('span', { class: 'rv-fold-chev' }, icon('ChevronRight', 18))),
    h('div', { class: 'rv-fold-body' }, body),
  )
}

/** Each section: its time against the plan, its pace when measured. */
function sectionsFold(rv: SessionReview, m: Metrics | null) {
  const pace = new Map((m?.sections ?? []).map(s => [s.title, s]))
  return fold(
    'Sections',
    rv.review.pacing.length,
    h(
      'div',
      { class: 'rv-rows' },
      rv.review.pacing.map(p => {
        const over = !!p.planned_s && Math.round(p.actual_s) > p.planned_s
        const sp = pace.get(p.title)
        const sub = [p.actual_s === 0 ? null : p.planned_s ? `${clock(p.actual_s * 1000)} of ${clock(p.planned_s * 1000)}` : clock(p.actual_s * 1000), sp ? (sp.wpm === null ? 'too short to pace' : `${sp.wpm} wpm${sp.verdict && sp.verdict !== 'ok' ? ` · ${VERDICT[sp.verdict]}` : ''}`) : null].filter(Boolean).join(' · ')
        return h(
          'div',
          { class: 'rv-row' },
          h('span', { class: 'rv-row-text' }, h('span', null, p.title), sub && h('small', null, sub)),
          p.actual_s === 0 ? pill('not reached', 'warn') : p.planned_s ? pill(over ? 'over' : 'in time', over ? 'warn' : 'ok') : pill('no plan', 'neutral'),
        )
      }),
    ),
  )
}

/** Pace overall and the fillers heard, against the talk's pace target. */
function fillersFold(m: Metrics) {
  const line = (title: string, f: Fillers) => h('div', { class: 'rv-row' }, h('span', { class: 'rv-row-text' }, h('span', null, title), h('small', null, f.counts.length ? f.counts.map(x => `${x.word} ${x.n}`).join(' · ') : 'none heard')), h('span', { class: 'rv-num' }, `${f.perMin}/min`))
  return fold(
    'Pace and fillers',
    1,
    h(
      'div',
      { class: 'rv-rows' },
      h('div', { class: 'rv-row' }, h('span', { class: 'rv-row-text' }, h('span', null, 'Pace'), h('small', null, `Target ${m.target.min}–${m.target.max} wpm`)), h('span', { class: 'rv-num' }, m.wpm === null ? 'too short' : `${m.wpm} wpm`)),
      line('Sounds (um, uh)', m.sounds),
      line('Filler words', m.fillerWords),
      h('div', { class: 'rv-info' }, info('About 12 fillers a minute lowered ratings in a study; 5 a minute didn’t. Sections are timed end to end from your first word.', 'About these numbers')),
    ),
    { badge: String(m.sounds.total + m.fillerWords.total) },
  )
}

/** Teammates' notes are off the main path (Rokid Step 5): only when some were sent. */
function notesFold(notes: SessionNotes | null) {
  if (!notes || !notes.notes.length) return null
  return fold(
    'Teammates’ notes',
    notes.notes.length,
    h(
      'div',
      { class: 'rv-rows' },
      notes.notes.map(n => h('div', { class: 'rv-row' }, h('span', { class: 'rv-row-text' }, h('span', null, n.text), h('small', null, `${n.sender} · ${NOTE_STATE[n.state] ?? n.state}${n.revision > 1 ? ` · edited ${n.revision - 1}×` : ''}`)))),
    ),
  )
}

/** The ⋯ menu: copy, share, Notion, delete. What they say lands in `flash` (and `manual`, `confirm`). */
function menuItems(c: ReviewContext, sessionId: string, rv: SessionReview | null, notes: SessionNotes | null, notion: boolean, at: { flash: HTMLElement; manual: HTMLElement; confirm: HTMLElement }): MenuItem[] {
  const { flash, manual, confirm } = at
  const say = (text: Kid) => (render(flash, text), flash.scrollIntoView?.({ block: 'nearest' }))
  const nav = navigator as Navigator & { share?: (d: { title?: string; text?: string }) => Promise<void> }
  const items: MenuItem[] = []
  if (rv) {
    items.push({
      label: 'Copy transcript',
      onclick: async () => {
        const text = transcriptText(rv)
        if (await copyText(text)) return void say('Transcript copied.')
        // This WebView won't copy: show it selected, so a long-press can.
        const box = h('textarea', { rows: 8, readOnly: true }, text)
        render(manual, box)
        box.focus()
        box.select()
        say('Long-press the selected text to copy.')
      },
    })
    if (typeof nav.share === 'function')
      items.push({ label: 'Share…', onclick: () => void nav.share!({ title: 'Talk transcript', text: transcriptText(rv) }).then(() => say('Shared.'), () => say('Not shared.')) })
    if (notion)
      items.push({
        label: 'Save debrief to Notion',
        onclick: async () => {
          say('Saving to Notion…')
          try {
            const page = await c.api.call<{ url: string }>('POST', `/sessions/${encodeURIComponent(sessionId)}/notion`)
            say(['Saved to Notion. ', page.url ? h('a', { href: page.url, target: '_blank', rel: 'noopener' }, 'Open it') : null])
          } catch (err) {
            say(err instanceof ApiError ? err.message : 'Couldn’t save to Notion.')
          }
        },
      })
  }
  items.push({
    label: 'Delete this talk’s record',
    danger: true,
    onclick: () => {
      if (notes?.session.state === 'live') return void say('End the talk first.')
      // A second, deliberate press: the confirmation in the sheet.
      render(
        confirm,
        note('Deletes the transcript, review and notes. Can’t be undone.', 'danger'),
        actions(
          textButton('Delete for good', async () => {
            try {
              await c.api.deleteSession(sessionId)
              c.go('#/live')
            } catch (err) {
              say(err instanceof ApiError ? err.message : 'Couldn’t delete it.')
            }
          }, { danger: true }),
          textButton('Cancel', () => render(confirm)),
        ),
      )
      confirm.scrollIntoView?.({ block: 'nearest' })
    },
  })
  return items
}

function ensureReviewStyles(): void {
  if (typeof document === 'undefined' || document.getElementById('ph-review-style')) return
  const style = document.createElement('style')
  style.id = 'ph-review-style'
  style.textContent = REVIEW_CSS
  document.head.appendChild(style)
}

const REVIEW_CSS = `
  .rv-meta { margin: -8px 0 0; font-size: 14px; color: var(--muted, #8b938d); display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; }
  .rv-stats { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
  .rv-stat { display: grid; justify-items: start; align-content: start; gap: 6px; padding: 14px 12px 12px; border-radius: 18px; background: var(--surface-2, #151917); min-width: 0; }
  .rv-stat-label { font-size: 12px; font-weight: 500; color: var(--muted, #8b938d); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 100%; }
  .rv-stat-value { font-size: 26px; line-height: 1; font-weight: 600; letter-spacing: -0.03em; font-variant-numeric: tabular-nums; color: var(--text, #f2f5f3); white-space: nowrap; }
  .rv-stat-value small { font-size: 12px; font-weight: 500; letter-spacing: 0; color: var(--muted, #8b938d); margin-left: 3px; }
  .rv-stat .ui-pill { height: 22px; padding: 0 8px; font-size: 11.5px; max-width: 100%; }
  .rv-confirm { display: grid; gap: 4px; } .rv-confirm:empty, .rv-manual:empty { display: none; }
  .rv-manual textarea { width: 100%; box-sizing: border-box; border-radius: 14px; background: var(--surface-2, #151917); color: var(--text, #f2f5f3); border: 1px solid rgba(255,255,255,0.08); padding: 12px; font: inherit; font-size: 13px; }

  .rv-folds { display: grid; }
  .rv-folds > * + * { box-shadow: inset 0 1px 0 var(--line, rgba(255,255,255,0.08)); }
  .rv-fold-head { display: flex; align-items: center; gap: 10px; min-height: 54px; cursor: pointer; list-style: none; }
  .rv-fold-head::-webkit-details-marker { display: none; }
  .rv-fold.empty .rv-fold-head { cursor: default; }
  .rv-fold-title { flex: 1; min-width: 0; font-size: 16px; font-weight: 550; letter-spacing: -0.01em; color: var(--text, #f2f5f3); }
  .rv-fold.empty .rv-fold-title { color: var(--muted, #8b938d); font-weight: 500; }
  .rv-fold-none { font-size: 13px; color: var(--faint, #5d655f); }
  .rv-fold-count { min-width: 22px; height: 22px; padding: 0 7px; box-sizing: border-box; border-radius: 11px; display: inline-grid; place-items: center; background: rgba(255,255,255,0.08); font-size: 12px; font-weight: 600; color: var(--text, #f2f5f3); }
  .rv-fold-chev { color: var(--faint, #5d655f); display: grid; transition: transform .2s ease; }
  .rv-fold[open] .rv-fold-chev { transform: rotate(90deg); }
  .rv-fold-body { padding: 0 0 16px; }

  .rv-items { list-style: none; margin: 0; padding: 0; display: grid; gap: 14px; }
  .rv-items p { margin: 0; font-size: 15px; line-height: 1.45; color: var(--text, #f2f5f3); }
  .rv-refs { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 6px; }
  #phone .rv-refs a.ph-time, #phone .rv-refs .ph-source { display: inline-flex; align-items: center; height: 24px; padding: 0 9px; border-radius: 12px; background: rgba(77,255,136,0.08); color: var(--hud, #4dff88); font-size: 12px; text-decoration: none; margin: 0; }
  #phone .rv-refs .ph-source { background: rgba(255,255,255,0.06); color: var(--muted, #8b938d); }
  .rv-rows { display: grid; }
  .rv-rows > * + * { box-shadow: inset 0 1px 0 var(--line, rgba(255,255,255,0.08)); }
  .rv-row { display: flex; align-items: center; gap: 12px; padding: 10px 0; }
  .rv-row-text { flex: 1; min-width: 0; display: grid; gap: 2px; font-size: 15px; color: var(--text, #f2f5f3); }
  .rv-row-text small { font-size: 13px; color: var(--muted, #8b938d); }
  .rv-num { font-size: 14px; font-variant-numeric: tabular-nums; color: var(--text, #f2f5f3); white-space: nowrap; }
  .rv-info { padding-top: 4px; }
  .rv-fold-body .ph-transcript { font-size: 14px; }
`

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
