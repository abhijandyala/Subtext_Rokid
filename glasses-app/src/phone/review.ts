// Section 3 P8: the review after End (PRD p.19). Everything links back to a moment ("1:14") or a source, gaps
// are shown as missing audio and never filled, teammates' notes are listed with what happened to them, and the
// speaker can copy (share) or delete it. Opening it never restarts anything.
// Reviews are stored as they were made, so old ones (no `kind` on items, no `status` on pacing) are read
// through the same helpers: their text is parsed back into fields where it has a known shape.
import { ApiError, type PacingEntry, type PhoneApi, type PrepView, type ReviewItem, type SessionNotes, type SessionReview, type SourceRefView, type Talk } from './api'
import { h, render } from './dom'
import { curly, duration, FURNITURE_LABEL, gapReason, gapText, moment, refLabel, sectionHeading, titleText, unreachedRange } from './format'
import { glassesHero } from './hero'
import { icon } from './icons'
import { reviewMetrics, type Fillers, type Metrics, type SectionPace } from './metrics'
import { normalizeSettings } from '../contract/settings'
import { actions, emptyState, info, note, oneLiner, overflowMenu, page, pill, primaryButton, screenTitle, sheet, textButton, topBar, type Kid, type MenuItem, type Tone } from './ui'

export interface ReviewContext {
  api: PhoneApi
  go(hash: string): void
  /** Pace and fillers (Rokid plan 5 #6): the plain-browser phone only; the G2 app's review keeps its three tiles. */
  metrics?: boolean
}

/** A pitch left 'live' this long was never ended (the laptop or glasses went away mid-pitch). Same value as
 *  notes-service/src/store.ts ABANDONED_AFTER_MS. */
export const ABANDONED_AFTER_MS = 6 * 3_600_000
/** Ended this long ago with no review: none is coming. */
const NO_REVIEW_AFTER_MS = 10 * 60_000

const SPEAKER: Record<string, string> = { wearer: 'You', other: 'Someone else', uncertain: 'Unclear' }
const NOTE_STATE: Record<string, string> = {
  received: 'not sent to glasses',
  pending: 'not sent to glasses',
  delivered: 'reached the glasses',
  shown: 'shown',
  hidden: 'shown, then hidden',
  spoken: 'said',
  withdrawn: 'taken back',
  expired: 'not shown in time',
  rejected: 'not delivered',
}

// ── reading a review (pure) ─────────────────────────────────────────────────────

export type SectionStatus = NonNullable<PacingEntry['status']>
export interface SectionView extends PacingEntry { status: SectionStatus }

/** One question as the Questions fold shows it. */
export interface QuestionView {
  question: string
  open: boolean
  asked_ms?: number
  answered_ms?: number
  /** Why it's open ("Not answered."), or what an old review said after the question. */
  note?: string
  /** A wrong figure in the answer. */
  wrong?: string
  /** "✓ Back to your talk 2 s later." */
  back?: string
  sources: SourceRefView[]
}

export interface ReviewSplit {
  sections: SectionView[]
  unreached: SectionView[]
  wrong: ReviewItem[]
  figures: ReviewItem[]
  skipped: ReviewItem[]
  good: ReviewItem[]
  questions: QuestionView[]
  teammates: ReviewItem[]
}

const key = (t: string) => titleText(t).toLowerCase()
const same = (a?: string, b?: string) => !!a && !!b && key(a) === key(b)
const noDot = (t: string) => t.trim().replace(/\.$/, '')
const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1)
const WRONG_TEXT = /^You said ["“]/
const isWrong = (i: ReviewItem) => (i.kind ? i.kind === 'wrong' : WRONG_TEXT.test(i.text))

/** "Title. · Label" (old reviews) → its two halves, split on the last " · ". */
function titleAndLabel(text: string): { title: string; label: string } | null {
  const at = text.lastIndexOf(' · ')
  if (at <= 0) return null
  const title = text.slice(0, at).trim()
  const label = text.slice(at + 3).trim()
  return title && label ? { title, label } : null
}

/** Every pacing entry with a status. Old reviews have none: a section after the last one with time wasn't
 *  reached; one before it with no time was skipped. Their refs come from the old items' sources
 *  ("Title · Label" points and "Picked up “Title · label”" strengths). */
export function sectionsOf(rv: SessionReview): SectionView[] {
  const pacing = rv.review.pacing
  const legacy = !pacing.some(p => p.status)
  let last = -1
  pacing.forEach((p, i) => {
    if (p.actual_s > 0) last = i
  })
  const refs = new Map<string, SourceRefView>()
  const oldTitle = (i: ReviewItem) => (i.kind || !i.sources[0] ? null : WRONG_TEXT.test(i.text) || /wasn’t said\.?$/.test(i.text) ? null : titleAndLabel(i.text.match(/^Picked up “(.+)”/)?.[1] ?? i.text))
  for (const i of [...rv.review.missed_points, ...rv.review.strengths]) {
    const t = oldTitle(i)
    if (t && !refs.has(key(t.title))) refs.set(key(t.title), i.sources[0])
  }
  return pacing.map((p, i) => {
    const src = p.ref ? null : refs.get(key(p.title))
    const status: SectionStatus = p.status ?? (legacy && i > last ? 'not_reached' : p.actual_s > 0 ? 'spoken' : 'skipped')
    return { ...p, status, ...(src ? { ref: src.ref, source_id: src.source_id } : {}) }
  })
}

/** An old missed item, parsed back into fields: a wrong figure, a left-out figure or a skipped point. */
function upgradeMissed(i: ReviewItem): ReviewItem {
  if (i.kind) return i
  let m = i.text.match(/^You said ["“](.+?)["”] at \d+:\d+; .+? says (.+?)\.?$/)
  if (m) return { ...i, kind: 'wrong', said: m[1], says: m[2] }
  if (WRONG_TEXT.test(i.text)) return { ...i, kind: 'wrong' }
  m = i.text.match(/^(.+) · (.+) wasn’t said\.?$/)
  if (m) return { ...i, kind: 'figure_missing', label: m[1], says: m[2] }
  const t = titleAndLabel(i.text)
  return t ? { ...i, kind: 'skipped', section_title: t.title, label: t.label } : { ...i, kind: 'skipped' }
}

/** An old strength, reworded the way new ones are: 'Picked up “Title. · core promise” 4 s after the cue.' →
 *  'Covered “Core promise” 4 s after the glasses showed it.' */
function upgradeStrength(i: ReviewItem): ReviewItem {
  if (i.kind) return i
  const m = i.text.match(/^Picked up “(.+)” (right|\d+ s) after the cue\.?$/)
  if (!m) return i
  const what = curly(cap(noDot(titleAndLabel(m[1])?.label ?? m[1])))
  return { ...i, kind: 'covered', label: what, text: `Covered “${what}” ${m[2]} after the glasses showed it.` }
}

/** Seconds back to the talk after an answer, from a back_on_track item (new or old wording). */
function backSecs(i: ReviewItem): number | null {
  if (/^Went straight back/.test(i.text)) return 0
  const m = i.text.match(/^Back to your talk (\d+) s after/)
  return m ? Number(m[1]) : null
}
/** The question a back_on_track item is about, by its quoted text (old items have no question_id). */
const backQuestion = (i: ReviewItem) => i.text.match(/answering “(.+)”\.?$/)?.[1] ?? null
const quoted = (t: string) => t.match(/^[“"](.+?)[”"]/)?.[1] ?? null
const DEFERRED = 'You said you’d come back to this, but didn’t.'

/** A question's own words and what to say under it, from a new item or an old one's text ('“q” · answered at
 *  00:41', '“q” · not answered', '“q” · deferred and not answered later'). */
function parseQuestion(i: ReviewItem, open: boolean): { question: string; note?: string; answered_ms?: number } {
  const q = quoted(i.text)
  const rest = q ? i.text.replace(/^[“"].+?[”"]\s*/, '').trim() : ''
  if (i.kind) return { question: q ?? i.text, note: open ? rest || 'Not answered.' : undefined, answered_ms: i.answered_ms }
  if (q) {
    let m = rest.match(/^· answered at (\d+):(\d+)$/)
    if (m) return { question: q, answered_ms: (Number(m[1]) * 60 + Number(m[2])) * 1000 }
    m = rest.match(/^· (deferred and not answered later|not answered)$/)
    if (m) return { question: q, note: m[1].startsWith('deferred') ? DEFERRED : 'Not answered.' }
    return { question: q, note: rest.replace(/^·\s*/, '') || (open ? 'Not answered.' : undefined) }
  }
  const at = i.text.indexOf(' · ')
  if (at > 0) return { question: i.text.slice(0, at), note: i.text.slice(at + 3) }
  return { question: i.text, note: open ? 'Not answered.' : undefined }
}

/** The review sorted into what each part of the page shows. `kind` decides; old items without one are parsed
 *  from their text (a wrong figure starts `You said "` or `You said “`; the rest are points not said). Old
 *  points in sections never reached, and slide furniture (the hackathon, the website), aren't listed. */
export function splitReview(rv: SessionReview): ReviewSplit {
  const sections = sectionsOf(rv)
  const lastId = sections.at(-1)?.section_id
  const sectionFor = (i: ReviewItem) =>
    sections.find(s => i.section_id && s.section_id === i.section_id) ??
    sections.find(s => same(s.title, i.section_title)) ??
    sections.find(s => s.ref && i.sources[0] && s.ref === i.sources[0].ref && (!s.source_id || s.source_id === i.sources[0].source_id))
  const missed = rv.review.missed_points.map(i => ({ old: !i.kind, item: upgradeMissed(i) }))
  const skipped: ReviewItem[] = []
  for (const { old, item } of missed) {
    if (item.kind !== 'skipped') continue
    const sec = sectionFor(item)
    if (sec?.status === 'not_reached') continue
    if (old && item.label && sec?.section_id !== lastId && FURNITURE_LABEL.test(item.label)) continue
    skipped.push(sec ? { ...item, section_id: sec.section_id, section_title: item.section_title ?? sec.title } : item)
  }
  // Touched points go last in their section.
  skipped.sort((a, b) => Number(!!a.touched) - Number(!!b.touched))

  // Back on track after an answer goes under that question; one that matches no question stays a strength.
  const strengths = rv.review.strengths.map(upgradeStrength)
  const isBack = (i: ReviewItem) => i.kind === 'back_on_track' || (!i.kind && backSecs(i) !== null && backQuestion(i) !== null)
  const attached = new Set<ReviewItem>()
  const question = (i: ReviewItem, open: boolean): QuestionView => {
    const p = parseQuestion(i, open)
    const back = open ? undefined : strengths.find(b => isBack(b) && ((i.question_id && b.question_id === i.question_id) || (!b.question_id && backQuestion(b) === p.question)))
    const secs = back ? backSecs(back) : null
    if (back) attached.add(back)
    return {
      question: p.question,
      open,
      asked_ms: i.asked_ms ?? i.at_ms,
      answered_ms: p.answered_ms,
      note: p.note,
      wrong: i.said,
      back: secs === null ? undefined : secs === 0 ? '✓ Went straight back to your talk.' : `✓ Back to your talk ${secs} s later.`,
      sources: i.sources,
    }
  }
  const questions = [...rv.review.open_questions.map(i => question(i, true)), ...rv.review.answered_questions.map(i => question(i, false))]
  const good = strengths.filter(i => !attached.has(i))

  return {
    sections,
    unreached: sections.filter(s => s.status === 'not_reached'),
    wrong: missed.filter(x => x.item.kind === 'wrong').map(x => x.item),
    figures: missed.filter(x => x.item.kind === 'figure_missing').map(x => x.item),
    skipped,
    good,
    questions,
    teammates: rv.review.teammate_missed ?? [],
  }
}

/** Old name, kept for callers: wrong figures apart from everything else in missed_points. */
export function splitMissed(items: ReviewItem[]): { wrongNumbers: ReviewItem[]; missed: ReviewItem[] } {
  return { wrongNumbers: items.filter(isWrong), missed: items.filter(i => !isWrong(i)) }
}

/** A wrong figure is fixed when you said the right one later. */
export const unfixed = (wrong: ReviewItem[]) => wrong.filter(i => i.fixed_ms === undefined)

/** Show who said each line only when the transcript knows: some line is yours or someone else's. */
export const hasSpeakers = (r: SessionReview) => r.transcript.some(l => l.speaker === 'wearer' || l.speaker === 'other')

/** The Time tile's pill: over, cut short ("of 5:00"), in time, or no limit. */
export function timePill(totalMs: number, limitS: number | null, anyNotReached: boolean): { text: string; tone: Tone } {
  if (!limitS) return { text: 'no limit', tone: 'neutral' }
  const over = totalMs - limitS * 1000
  if (over >= 1000) return { text: `${moment(over)} over`, tone: 'warn' }
  if (anyNotReached) return { text: `of ${moment(limitS * 1000)}`, tone: 'neutral' }
  return { text: 'in time', tone: 'ok' }
}

/** "You stopped at 0:38 of 5:00, on slide 1. 13 sections weren’t reached." Null when every section was reached. */
export function stoppedEarlyLine(sections: SectionView[], totalMs: number, limitS: number | null): string | null {
  const n = sections.filter(s => s.status === 'not_reached').length
  if (!n) return null
  const last = [...sections].reverse().find(s => s.status === 'spoken')
  const where = !last ? 'before the first section' : last.ref && /^slide \d+/i.test(last.ref.trim()) ? `on ${refLabel({ ref: last.ref, source_id: last.source_id }).toLowerCase()}` : `on “${titleText(last.title)}”`
  return `You stopped at ${moment(totalMs)}${limitS ? ` of ${moment(limitS * 1000)}` : ''}, ${where}. ${n} ${n === 1 ? 'section wasn’t' : 'sections weren’t'} reached.`
}

/** The Nothing heard line: the mic heard nothing, or audio was lost (first gap's start to last gap's end, with
 *  the longest gap's reason). */
export function nothingHeardLine(rv: SessionReview, totalMs: number): string {
  if (!rv.gaps.length) return `The mic didn’t pick up any speech in these ${moment(totalMs)}. Check the mic, then try again.`
  const from = Math.min(...rv.gaps.map(g => g.from_ms))
  const to = Math.max(...rv.gaps.map(g => g.to_ms))
  const longest = rv.gaps.reduce((a, b) => (b.to_ms - b.from_ms > a.to_ms - a.from_ms ? b : a))
  return `Audio was lost from ${moment(from)} to ${moment(to)} (${gapReason(longest.reason)}), so there’s nothing to review.`
}

type PrepSections = NonNullable<PrepView['prep']>['sections']

/** Points said out of your points in the sections you reached, counted against the talk's prep (furniture
 *  left out, as the server does). Null when there's no prep to count against, or it no longer matches. */
export function coverage(split: Pick<ReviewSplit, 'sections' | 'skipped'>, prep: PrepSections | null, wearerId: string | null): { said: number; total: number } | null {
  if (!prep) return null
  const reached = split.sections.filter(s => s.status !== 'not_reached' && !s.presenter)
  const ids = new Set(reached.map(s => s.section_id))
  const lastId = split.sections.at(-1)?.section_id
  const mine = prep.filter(s => ids.has(s.section_id) && (!wearerId || !s.presenter_id || s.presenter_id === wearerId))
  if (reached.length && !mine.length) return null
  const total = mine.reduce((n, s) => n + s.points.filter(pt => s.section_id === lastId || !FURNITURE_LABEL.test(pt.summary.split(' · ')[0])).length, 0)
  const mineIds = new Set(mine.map(s => s.section_id))
  const missed = split.skipped.filter(i => !i.section_id || mineIds.has(i.section_id)).length
  return { said: Math.max(0, total - missed), total }
}

/** Transcript and gaps in time order, as plain text (what Copy shares), after an optional header line.
 *  Empty when there's nothing to share. */
export function transcriptText(r: SessionReview, header?: string): string {
  const who = hasSpeakers(r)
  const rows = [
    ...r.transcript.map(l => ({ at: l.start_ms, text: `${moment(l.start_ms)} ${who ? `${SPEAKER[l.speaker] ?? l.speaker}: ` : ''}${l.text}` })),
    ...r.gaps.map(g => ({ at: g.from_ms, text: `${moment(g.from_ms)} [${noDot(gapText(g)).toLowerCase()}]` })),
  ].sort((a, b) => a.at - b.at)
  if (!rows.length) return ''
  return [...(header ? [header, ''] : []), ...rows.map(x => x.text)].join('\n')
}

// ── the screen ──────────────────────────────────────────────────────────────────

const notFound = <T>(p: Promise<T>) => p.catch(err => (err instanceof ApiError && err.status === 404 ? null : Promise.reject(err)))

function notFoundScreen(main: HTMLElement) {
  render(
    main,
    page(
      topBar({ back: '#/live', backLabel: 'Past pitches' }),
      glassesHero({ size: 'large', status: 'warn' }),
      sheet(emptyState({ title: 'Pitch not found', line: 'It may have been deleted.', action: { label: 'Past pitches', href: '#/live' } })),
    ),
  )
}

/** Which folds were open and where the page was, per review (so Back from a slide lands where you were). */
const viewKey = (sid: string) => `review.${sid}`
function saveView(main: HTMLElement, sid: string) {
  try {
    const open = [...main.querySelectorAll<HTMLElement>('details.rv-fold[open]')].map(d => d.dataset.fold).filter(Boolean)
    sessionStorage.setItem(viewKey(sid), JSON.stringify({ open, y: window.scrollY }))
  } catch {
    // Storage blocked: the page just opens closed.
  }
}
function restoreView(main: HTMLElement, sid: string) {
  try {
    const v = JSON.parse(sessionStorage.getItem(viewKey(sid)) ?? 'null') as { open?: string[]; y?: number } | null
    if (!v) return
    for (const id of v.open ?? []) {
      const d = main.querySelector<HTMLDetailsElement>(`details.rv-fold[data-fold="${CSS.escape(id)}"]`)
      if (d) d.open = true
    }
    if (typeof v.y === 'number') window.scrollTo(0, v.y)
  } catch {
    // Nothing kept, or storage blocked.
  }
}

export async function reviewScreen(main: HTMLElement, c: ReviewContext, sessionId: string, at: number | null) {
  ensureReviewStyles()
  const [r, notes, notion] = await Promise.all([
    notFound(c.api.review(sessionId)),
    notFound(c.api.sessionNotes(sessionId)),
    c.api.call<{ configured?: boolean } | null>('GET', '/notion').then(x => (typeof x?.configured === 'boolean' ? x.configured : null)).catch(() => null),
  ])
  if (r === null || (!notes && r.pending)) return notFoundScreen(main)
  const talkId = notes?.session.talk_id ?? null
  const talk = talkId ? await c.api.talk(talkId).catch(() => null) : null
  const started = notes ? new Date(notes.session.started_at) : null
  const ended = notes?.session.ended_at ? new Date(notes.session.ended_at) : null
  const abandoned = notes?.session.state === 'live' && !!started && Date.now() - started.getTime() > ABANDONED_AFTER_MS
  const running = notes?.session.state === 'live' && !abandoned
  /** The pitch and when (and, unless the Time tile says it, how long). */
  const meta = (o: { length?: boolean } = {}, ...extra: Kid[]) =>
    h(
      'div',
      { class: 'rv-meta' },
      [talk?.title, started?.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }), running ? 'still running' : o.length && started && ended ? moment(ended.getTime() - started.getTime()) : null].filter(Boolean).join(' · '),
      extra,
    )
  // What the ⋯ menu's actions say (copied, saved, can't delete), and the delete confirmation.
  const flash = note('')
  const manual = h('div', { class: 'rv-manual' })
  const confirm = h('div', { class: 'rv-confirm' })
  const totalOf = (rv: SessionReview | null) =>
    started && ended ? ended.getTime() - started.getTime() : rv ? Math.max(0, ...rv.transcript.map(l => l.end_ms), ...rv.gaps.map(g => g.to_ms)) : 0
  const menu = (rv: SessionReview | null, o: { notion: boolean } = { notion: false }) =>
    overflowMenu(menuItems(c, sessionId, { rv, notes, running, notion: o.notion, talk, started, totalMs: totalOf(rv) }, { flash, manual, confirm }))

  // Ended a while ago and still no review: none is coming. A pitch left 'live' for hours was never ended.
  const neverCame = () => abandoned || (notes?.session.state === 'ended' && !!ended && Date.now() - ended.getTime() > NO_REVIEW_AFTER_MS)
  if ((r.pending || !r.review) && neverCame()) {
    render(
      main,
      page(
        topBar({ back: '#/live', backLabel: 'Past pitches', actions: [menu(null)] }),
        glassesHero({ size: 'large' }),
        sheet(
          screenTitle('No review'),
          oneLiner(abandoned ? 'This pitch was never ended, so there’s no review.' : 'No review was made for this pitch. Subtext’s server didn’t send one, often because it was offline or restarted when the pitch ended.'),
          meta({ length: true }),
          flash,
          confirm,
          notesFold(notes),
        ),
      ),
    )
    return
  }
  if (r.pending || !r.review) {
    render(
      main,
      page(
        topBar({ back: '#/live', backLabel: 'Past pitches', actions: [menu(null)] }),
        glassesHero({ size: 'large' }),
        sheet(screenTitle('Building your review'), oneLiner('It opens here when it’s ready.'), meta({ length: true }), flash, confirm, notesFold(notes)),
      ),
    )
    // Ask again every 2 s; draw it once it's there, or once it's clear none is coming.
    const here = location.hash
    let errors = 0
    const gone = () => location.hash !== here || !main.isConnected
    const again = () =>
      setTimeout(async () => {
        if (gone()) return
        let x: Awaited<ReturnType<PhoneApi['review']>>
        try {
          x = await c.api.review(sessionId)
          errors = 0
        } catch (err) {
          if (gone()) return
          if (err instanceof ApiError && err.status === 404) return notFoundScreen(main)
          if (++errors >= 5) return void render(flash, 'Can’t check right now. Pull down to try again.')
          return void again()
        }
        if (gone()) return
        if ((!x.pending && x.review) || neverCame()) return void reviewScreen(main, c, sessionId, at)
        again()
      }, 2000)
    again()
    return
  }

  const rv = r.review
  const totalMs = totalOf(rv)
  const header = (...extra: Kid[]) => [screenTitle('Review'), meta({}, r.simulated && [pill('Sample', 'neutral'), info('Made by a test stand-in, not by the real Subtext server.', 'About this sample')]), ...extra]

  // Nothing heard: no tiles or folds to grade, only what happened and the teammates' notes.
  if (!rv.transcript.length) {
    render(
      main,
      page(
        topBar({ back: '#/live', backLabel: 'Past pitches', actions: [menu(rv, { notion: notion === true })] }),
        glassesHero({ size: 'large', status: 'warn' }),
        sheet(
          ...header(),
          emptyState({ title: 'Nothing heard', line: nothingHeardLine(rv, totalMs), action: { label: 'Past pitches', href: '#/live' } }),
          flash,
          confirm,
          h('div', { class: 'rv-folds' }, notesFold(notes)),
        ),
      ),
    )
    return
  }

  const [settings, prep] = await Promise.all([
    c.metrics && talkId ? c.api.talkSettings(talkId).then(x => normalizeSettings(x?.settings)).catch(() => null) : null,
    c.metrics && talkId ? c.api.prep(talkId).catch(() => null) : null,
  ])
  const metrics = settings ? reviewMetrics(rv, settings) : null
  const split = splitReview(rv)
  const planned = rv.review.pacing.reduce((n, p) => n + (p.planned_s ?? 0), 0)
  const limitS = talk?.time_limit_s || planned || null
  const reviewHash = `#/review/${encodeURIComponent(sessionId)}`

  /** Mark the transcript line at `ms` (the last one that starts by then), opening the Transcript fold. */
  const showMoment = (ms: number) => {
    const fold = main.querySelector<HTMLDetailsElement>('details[data-fold="transcript"]')
    if (fold) fold.open = true
    const all = [...main.querySelectorAll<HTMLElement>('.ph-line')]
    const target = all.filter(x => Number(x.dataset.ms) <= ms).at(-1) ?? all[0]
    all.forEach(x => x.classList.remove('ph-here'))
    target?.classList.add('ph-here')
    target?.scrollIntoView?.({ block: 'center' })
  }
  const momentLink = (ms: number | undefined, label?: string) =>
    ms === undefined
      ? null
      : h(
          'a',
          {
            class: 'ph-time',
            href: `${reviewHash}?at=${ms}`,
            onclick: (e: MouseEvent) => {
              // Stay on this page: no redraw, so open folds stay open. The URL still records the moment.
              e.preventDefault()
              showMoment(ms)
              history.replaceState(null, '', `${reviewHash}?at=${ms}`)
            },
          },
          label ? `${label} ${moment(ms)}` : moment(ms),
        )
  const sourceLink = (s: SourceRefView, label = refLabel(s)) =>
    s.source_id === 'correction' || !talkId
      ? h('span', { class: 'ph-source' }, label)
      : h(
          'a',
          {
            class: 'ph-source',
            href: `#/talk/${encodeURIComponent(talkId)}/source/${encodeURIComponent(s.source_id)}?at=${encodeURIComponent(s.ref)}&from=${encodeURIComponent(reviewHash)}`,
            onclick: () => saveView(main, sessionId),
          },
          label,
        )
  const refs = (...kids: Kid[]) => (kids.flat(5).some(Boolean) ? h('div', { class: 'rv-refs' }, kids) : null)

  // ── the folds ──
  const SHOW = 5
  const goodRows = split.good.map((i, n) => h('li', { hidden: n >= SHOW || null }, h('p', null, i.text), refs(momentLink(i.at_ms), i.sources.slice(0, 1).map(s => sourceLink(s)))))
  const more = split.good.length - SHOW
  const goodFold = fold('good', 'What went well', split.good.length, [
    h('ul', { class: 'rv-items' }, goodRows),
    more > 0 &&
      h(
        'div',
        { class: 'rv-more' },
        textButton(`Show ${more} more`, e => {
          goodRows.forEach(x => (x.hidden = false))
          ;(e.currentTarget as HTMLElement).remove()
        }),
      ),
  ])

  const wrongRow = (i: ReviewItem) => {
    const src = i.sources[0]
    const text =
      i.said && i.says
        ? `You said “${i.said}”. ${src ? refLabel(src) : 'Your slides'} says ${noDot(i.says)}.${i.repeat && i.repeat > 1 ? ` You said it ${i.repeat} times.` : ''}`
        : i.text.replace(/"([^"]*)"/g, '“$1”')
    return h('li', null, h('p', null, text), i.fixed_ms !== undefined && h('p', { class: 'rv-sub' }, `You fixed it at ${moment(i.fixed_ms)}.`), refs(momentLink(i.at_ms), src && sourceLink(src)))
  }
  const figureRow = (i: ReviewItem) => h('li', null, h('p', null, i.says && i.label ? `You left out ${noDot(i.says)} (${noDot(i.label)}).` : i.text), refs(i.sources.slice(0, 1).map(s => sourceLink(s))))
  const wrongOpen = unfixed(split.wrong).length
  const numbersFold = fold('numbers', 'Numbers to check', split.wrong.length + split.figures.length, h('ul', { class: 'rv-items' }, split.wrong.map(wrongRow), split.figures.map(figureRow)), { badge: String(wrongOpen + split.figures.length) })

  const skippedFold = fold('skipped', 'Skipped points', split.skipped.length, groupedPoints(split.skipped, split.sections, sourceLink))

  const questionsFold = fold(
    'questions',
    'Questions',
    split.questions.length,
    h(
      'ul',
      { class: 'rv-items' },
      split.questions.map(q =>
        h(
          'li',
          null,
          h('p', null, `“${q.question}”`),
          q.note && h('p', { class: 'rv-sub' }, q.note),
          q.wrong && h('p', { class: 'rv-sub' }, `Your answer had the wrong figure: ${q.wrong}.`),
          q.back && h('p', { class: 'rv-sub rv-ok' }, q.back),
          refs(momentLink(q.asked_ms, 'Asked'), momentLink(q.answered_ms, 'Answered'), q.sources.slice(0, 1).map(s => sourceLink(s))),
        ),
      ),
    ),
  )

  const teamFold = split.teammates.length ? fold('team', 'Teammates’ parts', split.teammates.length, teammatesBody(split.teammates, split.sections, sourceLink)) : null

  const lines = transcriptRows(rv)
  const transcript = fold('transcript', 'Transcript', rv.transcript.length, [h('ol', { class: 'ph-transcript' }, lines), rv.gaps.length > 0 && h('div', { class: 'rv-info' }, info('Subtext never fills a gap with guesses from your slides.', 'About gaps'))])

  const notReached = split.unreached.length > 0
  const stopped = stoppedEarlyLine(split.sections, totalMs, limitS)
  render(
    main,
    page(
      topBar({ back: '#/live', backLabel: 'Past pitches', actions: [menu(rv, { notion: notion !== false })] }),
      glassesHero({ size: 'large' }),
      sheet(
        ...header(stopped && oneLiner(stopped)),
        stats({
          totalMs,
          limitS,
          anyNotReached: notReached,
          metrics,
          wrongUnfixed: wrongOpen,
          skippedCount: split.skipped.filter(i => !i.touched).length,
          coveredOf: metrics ? coverage(split, prep?.prep?.sections ?? null, talk?.wearer_presenter_id ?? null) : null,
          reached: split.sections.filter(s => s.status !== 'not_reached').length,
          sections: split.sections.length,
        }),
        flash,
        manual,
        confirm,
        h('div', { class: 'rv-folds' }, goodFold, numbersFold, skippedFold, questionsFold, sectionsFold(split, metrics), metrics && deliveryFold(metrics), teamFold, transcript, notesFold(notes)),
        actions(primaryButton('Done', () => c.go('#/'))),
      ),
    ),
  )
  main.querySelectorAll<HTMLDetailsElement>('details.rv-fold').forEach(d => d.addEventListener('toggle', () => saveView(main, sessionId)))
  if (at !== null) showMoment(at)
  else restoreView(main, sessionId)
}

/** Skipped points under their section: "Slide 1 · Test a change…" with an Open slide chip, then each point's
 *  label in bold and its sentence under it. Points with no section go in one list at the end. */
function groupedPoints(items: ReviewItem[], sections: SectionView[], sourceLink: (s: SourceRefView, label?: string) => HTMLElement, o: { heading?: (title: string) => string } = {}): Kid {
  const groups = new Map<string, ReviewItem[]>()
  const loose: ReviewItem[] = []
  for (const i of items) {
    const k = i.section_id ?? (i.section_title ? `title:${key(i.section_title)}` : null)
    if (!k) loose.push(i)
    else groups.set(k, [...(groups.get(k) ?? []), i])
  }
  const order = (k: string) => {
    const at = sections.findIndex(s => s.section_id === k)
    return at < 0 ? sections.length : at
  }
  const blocks = [...groups.entries()]
    .sort((a, b) => order(a[0]) - order(b[0]))
    .map(([k, list]) => {
      const sec = sections.find(s => s.section_id === k)
      const title = sec?.title ?? list[0].section_title ?? ''
      const src: SourceRefView | null = sec?.ref ? { source_id: sec.source_id ?? list[0].sources[0]?.source_id ?? '', revision: list[0].sources[0]?.revision ?? 0, ref: sec.ref } : (list[0].sources[0] ?? null)
      const heading = sectionHeading({ title, ref: src?.ref, source_id: src?.source_id })
      const open = src && src.source_id ? sourceLink(src, /^slide/i.test(src.ref) ? 'Open slide' : /^page/i.test(src.ref) ? 'Open page' : 'Open') : null
      return h('div', { class: 'rv-group' }, h('div', { class: 'rv-group-head' }, h('span', null, o.heading ? o.heading(heading) : heading), open && h('span', { class: 'rv-refs' }, open)), h('ul', { class: 'rv-items' }, list.map(i => pointRow(i, title))))
    })
  return [blocks, loose.length > 0 && h('ul', { class: 'rv-items' }, loose.map(i => pointRow(i, '')))]
}

/** One point not said: its label in bold, its sentence under it (just one when they'd repeat each other). */
function pointRow(i: ReviewItem, sectionTitle: string) {
  if (i.kind === 'figure_missing') return h('li', null, h('p', null, i.says && i.label ? `You left out ${noDot(i.says)} (${noDot(i.label)}).` : i.text))
  const label = i.label ? curly(noDot(i.label)) : null
  const summary = i.summary ? curly(i.summary.trim()) : null
  const touched = i.touched && h('p', { class: 'rv-sub' }, 'You mentioned this but didn’t fully say it.')
  if (!label) return h('li', null, h('p', null, summary ?? i.text), touched)
  if (!summary || same(summary, label)) return h('li', null, h('p', { class: 'rv-label' }, label), touched)
  if (same(label, sectionTitle)) return h('li', null, h('p', null, summary), touched)
  return h('li', null, h('p', { class: 'rv-label' }, label), h('p', { class: 'rv-sub' }, summary), touched)
}

/** Teammates' points not covered, under "Adhvik didn’t cover". */
function teammatesBody(items: ReviewItem[], sections: SectionView[], sourceLink: (s: SourceRefView, label?: string) => HTMLElement): Kid {
  const by = new Map<string, ReviewItem[]>()
  for (const i of items) by.set(i.presenter ?? 'A teammate', [...(by.get(i.presenter ?? 'A teammate') ?? []), i])
  return [...by.entries()].map(([name, list]) => h('div', { class: 'rv-team' }, h('p', { class: 'rv-team-head' }, `${name} didn’t cover`), groupedPoints(list, sections, sourceLink)))
}

/** Transcript lines and gaps in time order. Who said a line shows only when the transcript knows, and only
 *  when the speaker changes. */
function transcriptRows(rv: SessionReview): HTMLElement[] {
  const who = hasSpeakers(rv)
  let prev: string | null = null
  return [
    ...rv.transcript.map(l => {
      const show = who && l.speaker !== prev
      prev = l.speaker
      return {
        at: l.start_ms,
        el: h('li', { class: `ph-line ${l.speaker}`, 'data-ms': String(l.start_ms) }, h('span', { class: 'ph-time' }, moment(l.start_ms)), show && h('span', { class: `ph-who${l.speaker === 'uncertain' ? ' rv-unclear' : ''}` }, SPEAKER[l.speaker] ?? l.speaker), h('span', null, l.text)),
      }
    }),
    ...rv.gaps.map(g => ({
      at: g.from_ms,
      el: h('li', { class: 'ph-line gap', 'data-ms': String(g.from_ms) }, h('span', { class: 'ph-time' }, moment(g.from_ms)), h('span', { class: 'rv-gap' }, gapText(g), ' ', pill('gap', 'warn'))),
    })),
  ]
    .sort((a, b) => a.at - b.at)
    .map(x => x.el)
}

const VERDICT = { slow: 'slow', ok: 'in range', fast: 'fast' } as const

interface StatsInput {
  totalMs: number
  limitS: number | null
  anyNotReached: boolean
  metrics: Metrics | null
  wrongUnfixed: number
  skippedCount: number
  coveredOf: { said: number; total: number } | null
  reached: number
  sections: number
}

/** Three tiles. G2 (no metrics): Time | Wrong figures | Skipped. Rokid: Time | Covered | Pace. */
function stats(o: StatsInput) {
  const tile = (label: string, value: string, unit: string | null, sub: Kid) => h('div', { class: 'rv-stat' }, h('span', { class: 'rv-stat-label' }, label), h('span', { class: 'rv-stat-value' }, value, unit && h('small', null, unit)), sub)
  const tp = timePill(o.totalMs, o.limitS, o.anyNotReached)
  const time = tile('Time', moment(o.totalMs), null, pill(tp.text, tp.tone))
  const skipped = tile('Skipped', String(o.skippedCount), o.skippedCount === 1 ? 'point' : 'points', o.skippedCount ? pill('to review', 'warn') : pill('none', 'ok'))
  const m = o.metrics
  if (!m) return h('div', { class: 'rv-stats' }, time, tile('Wrong figures', String(o.wrongUnfixed), null, o.wrongUnfixed ? pill('check', 'warn') : pill('none', 'ok')), skipped)
  const cov = o.coveredOf
  const covPill = o.wrongUnfixed ? pill(`${o.wrongUnfixed} wrong figure${o.wrongUnfixed === 1 ? '' : 's'}`, 'warn') : o.anyNotReached ? pill(`${o.reached}/${o.sections} reached`, 'neutral') : pill('all sections', 'ok')
  return h(
    'div',
    { class: 'rv-stats' },
    time,
    // Without the talk's prep there's no total to count against: show what was skipped instead.
    cov ? tile('Covered', cov.total ? String(cov.said) : '–', cov.total ? `of ${cov.total}` : null, covPill) : skipped,
    tile('Pace', m.wpm === null ? '–' : String(m.wpm), m.wpm === null ? null : 'wpm', m.wpm === null ? pill('too short', 'neutral') : pill(VERDICT[m.verdict!], m.verdict === 'ok' ? 'ok' : 'warn')),
  )
}

/** A compact section: title and a badge; tap to open. Nothing in it: no row at all. `badge: null` shows none. */
function fold(id: string, title: string, count: number, body: Kid, o: { open?: boolean; badge?: string | null } = {}): HTMLElement | null {
  if (!count) return null
  return h(
    'details',
    { class: 'rv-fold', 'data-fold': id, open: o.open || null },
    h('summary', { class: 'rv-fold-head' }, h('span', { class: 'rv-fold-title' }, title), o.badge !== null && h('span', { class: 'rv-fold-count' }, o.badge ?? String(count)), h('span', { class: 'rv-fold-chev' }, icon('ChevronRight', 18))),
    h('div', { class: 'rv-fold-body' }, body),
  )
}

/** Each section reached: its time against the plan, and its pace when measured. Then one row for every
 *  section not reached, which opens to list them. */
function sectionsFold(split: ReviewSplit, m: Metrics | null) {
  const pace = new Map<string, SectionPace>((m?.sections ?? []).map(s => [s.section_id, s]))
  const title = (p: SectionView) => [sectionHeading(p), p.presenter && h('span', { class: 'rv-muted' }, ` · ${p.presenter}`)]
  const rows = split.sections
    .filter(p => p.status !== 'not_reached')
    .map(p => {
      const over = !!p.planned_s && Math.round(p.actual_s) > p.planned_s
      const sp = pace.get(p.section_id)
      const time = p.status === 'skipped' ? (p.planned_s ? `${duration(p.planned_s * 1000)} planned` : null) : p.planned_s ? `${duration(p.actual_s * 1000)} of ${duration(p.planned_s * 1000)}` : duration(p.actual_s * 1000)
      const wpm = sp && sp.wpm !== null ? `${sp.wpm} wpm${sp.verdict && sp.verdict !== 'ok' ? ` · ${VERDICT[sp.verdict]}` : ''}` : null
      const sub = [time, wpm].filter(Boolean).join(' · ')
      const tone = p.status === 'skipped' ? pill('skipped', 'neutral') : p.planned_s ? pill(over ? 'over' : 'in time', over ? 'warn' : 'ok') : pill('no plan', 'neutral')
      return h('div', { class: 'rv-row' }, h('span', { class: 'rv-row-text' }, h('span', null, title(p)), sub && h('small', null, sub)), tone)
    })
  const un = split.unreached
  const plannedS = un.reduce((n, p) => n + (p.planned_s ?? 0), 0)
  const unRow =
    un.length > 0 &&
    h(
      'details',
      { class: 'rv-unreached' },
      h('summary', { class: 'rv-row' }, h('span', { class: 'rv-row-text' }, h('span', null, `Not reached · ${unreachedRange(un)}`), plannedS > 0 && h('small', null, `${duration(plannedS * 1000)} planned`)), pill('not reached', 'neutral'), h('span', { class: 'rv-fold-chev' }, icon('ChevronRight', 16))),
      h(
        'div',
        { class: 'rv-rows' },
        un.map(p => h('div', { class: 'rv-row rv-row-quiet' }, h('span', { class: 'rv-row-text' }, h('small', null, [sectionHeading(p), p.planned_s ? ` · ${duration(p.planned_s * 1000)} planned` : ''])))),
      ),
    )
  return fold('sections', 'Time by section', split.sections.length, h('div', { class: 'rv-rows' }, rows, unRow), { badge: null })
}

/** Pace overall and the fillers heard, against the talk's pace target. */
function deliveryFold(m: Metrics) {
  const rate = (f: Fillers) => (f.total ? `${f.total} · ${f.perMin === null ? '–' : `${f.perMin}/min`}` : 'none')
  const line = (title: string, f: Fillers) => h('div', { class: 'rv-row' }, h('span', { class: 'rv-row-text' }, h('span', null, title), f.counts.length > 0 && h('small', null, f.counts.map(x => `${x.word} ${x.n}`).join(' · '))), h('span', { class: 'rv-num' }, rate(f)))
  return fold(
    'delivery',
    'Delivery',
    1,
    h(
      'div',
      { class: 'rv-rows' },
      h('div', { class: 'rv-row' }, h('span', { class: 'rv-row-text' }, h('span', null, 'Pace'), h('small', null, `Target ${m.target.min}–${m.target.max} wpm`)), h('span', { class: 'rv-num' }, m.wpm === null ? 'too short' : `${m.wpm} wpm`)),
      line('Sounds (um, uh)', m.sounds),
      line('Filler words', m.fillerWords),
      h('div', { class: 'rv-info' }, info('About 12 fillers a minute lowered ratings in a study; 5 a minute didn’t.', 'About these numbers')),
    ),
    { badge: m.wpm === null ? null : `${m.wpm} wpm` },
  )
}

/** Teammates' notes are off the main path (Rokid Step 5): only when some were sent. */
function notesFold(notes: SessionNotes | null) {
  if (!notes || !notes.notes.length) return null
  const edits = (n: number) => (n <= 0 ? '' : n === 1 ? ' · edited once' : ` · edited ${n} times`)
  return fold(
    'notes',
    'Teammates’ notes',
    notes.notes.length,
    h(
      'div',
      { class: 'rv-rows' },
      notes.notes.map(n => h('div', { class: 'rv-row' }, h('span', { class: 'rv-row-text' }, h('span', null, n.text), h('small', null, `${n.sender} · ${NOTE_STATE[n.state] ?? n.state}${edits(n.revision - 1)}`)))),
    ),
  )
}

interface MenuState {
  rv: SessionReview | null
  notes: SessionNotes | null
  /** Still live and not abandoned: it can't be deleted yet. */
  running: boolean
  notion: boolean
  talk: Talk | null
  started: Date | null
  totalMs: number
}

/** The ⋯ menu: copy, share, Notion, delete. What they say lands in `flash` (and `manual`, `confirm`). */
function menuItems(c: ReviewContext, sessionId: string, s: MenuState, at: { flash: HTMLElement; manual: HTMLElement; confirm: HTMLElement }): MenuItem[] {
  const { flash, manual, confirm } = at
  const { rv } = s
  const say = (text: Kid) => (render(flash, text), flash.scrollIntoView?.({ block: 'nearest' }))
  const nav = navigator as Navigator & { share?: (d: { title?: string; text?: string }) => Promise<void> }
  const items: MenuItem[] = []
  const title = s.talk?.title || 'Pitch'
  const head = [title, s.started?.toLocaleDateString([], { month: 'short', day: 'numeric' }), moment(s.totalMs)].filter(Boolean).join(' · ')
  if (rv && rv.transcript.length) {
    items.push({
      label: 'Copy transcript',
      onclick: async () => {
        const text = transcriptText(rv, head)
        if (await copyText(text)) return void say('Transcript copied.')
        // This WebView won't copy: show it selected, so a long-press can.
        const box = h('textarea', { rows: 8, readOnly: true }, text)
        render(manual, box)
        box.focus()
        box.select()
        say('Long-press the selected text to copy.')
      },
    })
    if (typeof nav.share === 'function') items.push({ label: 'Share…', onclick: () => void nav.share!({ title: `${title} transcript`, text: transcriptText(rv, head) }).then(() => say('Shared.'), () => say('Not shared.')) })
  }
  if (rv && s.notion)
    items.push({
      label: 'Save to Notion',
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
  items.push({
    label: 'Delete this pitch',
    danger: true,
    onclick: () => {
      if (s.running) return void say('This pitch is still running. End it on the glasses first.')
      // A second, deliberate press: the confirmation in the sheet.
      render(
        confirm,
        note('Deletes this pitch’s transcript, review and notes. Your slides stay. This can’t be undone.', 'danger'),
        actions(
          textButton(
            'Delete for good',
            async () => {
              try {
                await c.api.deleteSession(sessionId)
                c.go('#/live')
              } catch (err) {
                say(err instanceof ApiError ? err.message : 'Couldn’t delete it.')
              }
            },
            { danger: true },
          ),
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
  .rv-fold-title { flex: 1; min-width: 0; font-size: 16px; font-weight: 550; letter-spacing: -0.01em; color: var(--text, #f2f5f3); }
  .rv-fold-count { min-width: 22px; height: 22px; padding: 0 7px; box-sizing: border-box; border-radius: 11px; display: inline-grid; place-items: center; background: rgba(255,255,255,0.08); font-size: 12px; font-weight: 600; color: var(--text, #f2f5f3); white-space: nowrap; }
  .rv-fold-chev { color: var(--faint, #5d655f); display: grid; transition: transform .2s ease; }
  .rv-fold[open] > .rv-fold-head .rv-fold-chev { transform: rotate(90deg); }
  .rv-fold-body { padding: 0 0 16px; }

  .rv-items { list-style: none; margin: 0; padding: 0; display: grid; gap: 14px; }
  .rv-items p { margin: 0; font-size: 15px; line-height: 1.45; color: var(--text, #f2f5f3); }
  .rv-items p.rv-label { font-weight: 600; }
  .rv-items p.rv-sub { margin-top: 2px; font-size: 14px; color: var(--muted, #8b938d); }
  .rv-items p.rv-sub.rv-ok { color: var(--hud, #4dff88); }
  .rv-items li[hidden] { display: none; }
  .rv-more { padding-top: 6px; }
  .rv-refs { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 6px; }
  #phone .rv-refs a.ph-time, #phone .rv-refs .ph-source { position: relative; display: inline-flex; align-items: center; height: 24px; padding: 0 9px; border-radius: 12px; background: rgba(77,255,136,0.08); color: var(--hud, #4dff88); font-family: inherit; font-size: 12px; font-weight: 500; font-variant-numeric: tabular-nums; letter-spacing: 0; text-decoration: none; margin: 0; }
  #phone .rv-refs .ph-source { background: rgba(255,255,255,0.06); color: var(--muted, #8b938d); }
  /* A 24px chip with a 44px place to tap. */
  #phone .rv-refs a::before { content: ''; position: absolute; inset: -10px -4px; }
  .rv-group + .rv-group, .rv-items + .rv-group, .rv-group + .rv-items { margin-top: 18px; }
  .rv-group-head { display: flex; align-items: center; gap: 10px; margin: 0 0 10px; font-size: 13px; font-weight: 600; line-height: 1.35; color: var(--muted, #8b938d); }
  .rv-group-head > span:first-child { flex: 1; min-width: 0; }
  .rv-group-head .rv-refs { margin: 0; flex: none; }
  .rv-team + .rv-team { margin-top: 20px; }
  .rv-team-head { margin: 0 0 10px; font-size: 15px; font-weight: 600; color: var(--text, #f2f5f3); }
  .rv-rows { display: grid; }
  .rv-rows > * + * { box-shadow: inset 0 1px 0 var(--line, rgba(255,255,255,0.08)); }
  .rv-row { display: flex; align-items: center; gap: 12px; padding: 10px 0; }
  .rv-row-text { flex: 1; min-width: 0; display: grid; gap: 2px; font-size: 15px; color: var(--text, #f2f5f3); }
  .rv-row-text small { font-size: 13px; color: var(--muted, #8b938d); }
  .rv-row-quiet { padding: 6px 0; }
  .rv-muted { color: var(--muted, #8b938d); }
  .rv-unreached > summary { list-style: none; cursor: pointer; }
  .rv-unreached > summary::-webkit-details-marker { display: none; }
  .rv-unreached > .rv-rows { padding: 0 0 6px 12px; }
  .rv-unreached[open] > summary .rv-fold-chev { transform: rotate(90deg); }
  .rv-num { font-size: 14px; font-variant-numeric: tabular-nums; color: var(--text, #f2f5f3); white-space: nowrap; }
  .rv-info { padding-top: 4px; }
  .rv-fold-body .ph-transcript { font-size: 14px; }
  .rv-fold-body .ph-time { font-family: inherit; font-size: 13px; font-weight: 500; font-variant-numeric: tabular-nums; letter-spacing: 0; color: var(--muted, #8b938d); }
  .rv-fold-body .ph-who { font-family: inherit; font-size: 13px; font-weight: 500; text-transform: none; letter-spacing: 0; color: var(--muted, #8b938d); }
  .rv-fold-body .ph-who.rv-unclear { color: var(--faint, #5d655f); }
  .rv-fold-body .ph-line.gap { color: inherit; }
  .rv-gap { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 6px; color: var(--muted, #8b938d); }
  .rv-gap .ui-pill { height: 20px; padding: 0 7px; font-size: 11px; }
`

/** P12: a "Save to Notion" button. Always shown; never automatic. Without Notion set up on the laptop,
 *  the press says what to add there. */
export function notionButton(api: { call<T>(method: string, path: string, body?: unknown): Promise<T> }, path: string, label: string, msg: HTMLElement) {
  const b = h('button', {}, label)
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
