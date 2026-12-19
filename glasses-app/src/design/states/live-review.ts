// Design states: Live & review. Each is a DesignState (../types.ts) over the base world (../world.ts).
// In the order a speaker meets them: the glasses live screen (#/glasses/:id, glasses-live.ts) from
// "Connecting…" to "Building your review…", the rehearse-on-this-device Live screen (#/live, live.ts),
// then the review (#/review/:sid, review.ts + metrics.ts) in each of its looks.
import type { SubtextSettings } from '../../contract/settings'
import { SLOTS } from '../../lens/layout'
import type { GlassesEvent, GlassesView, PacingEntry, ReviewItem, SessionNotes, SessionReview, SourceRefView } from '../../phone/api'
import type { LensMirror } from '../../phone/g2-lens'
import type { LiveStatus } from '../../phone/live'
import { click, fakeSession, open, sleep, waitFor } from '../helpers'
import type { DesignState } from '../types'
import { CAMPUS, DECK, MAYA, PAST_SESSION, RUN_SESSION, glassesReady, settingsDoc, type ApiWorld } from '../world'

// ── the glasses live screen: a run, its lens messages, the clock ──────────────

const GLASSES = `#/glasses/${CAMPUS}`
const NOT_STARTED = 'Glasses didn’t start. Is Subtext open on the glasses?' // notes-service/src/glasses.ts

let n = 0
const mid = () => `dl-${++n}`
const slide = (k: number): SourceRefView => ({ source_id: DECK, revision: 1, ref: `slide ${k}` })

/** Lens messages, numbered from 1, a few seconds old. */
function events(msgs: Array<Record<string, unknown>>): GlassesEvent[] {
  const base = Date.now() - 3000
  return msgs.map((m, i) => ({ seq: i + 1, at: new Date(base + i * 300).toISOString(), msg: { v: 0, msg_id: mid(), session_id: RUN_SESSION, ...m } }))
}
const said = (text: string, startS: number, turn: number) => ({ type: 'transcript_update', utterance_id: `u-${startS}`, text, final: true, start_ms: startS * 1000, end_ms: (startS + 5) * 1000, speaker: 'wearer', turn_id: turn })
const pause = (atS: number, turn: number) => ({ type: 'pause_start', pause_id: `pz-${atS}`, at_ms: atS * 1000, turn_id: turn })
const cue = (kind: string, label: string, text: string, turn: number, priority: number, src?: number) => ({
  type: 'cue_show',
  cue_id: `c-${kind}-${turn}`,
  kind,
  label,
  text,
  sources: src ? [slide(src)] : [],
  turn_id: turn,
  recipient_presenter_id: MAYA,
  priority,
})

/** speech-service's pitch clock (Dec 19), `elapsedS` into Campus Crate's 4:00 when the frame opens. The
 *  events are about 3 s old (events()), so the clock is sent that much earlier on the audio timeline. */
const pitchClock = (elapsedS: number, qaFromS?: number) => ({
  type: 'session_clock',
  elapsed_ms: (elapsedS - 3) * 1000,
  time_limit_s: 240,
  phase: qaFromS === undefined ? 'talk' : 'qa',
  ...(qaFromS === undefined ? {} : { phase_started_ms: qaFromS * 1000 }),
})
/** A question someone else asked, and what the lens answered (question_asked). */
const asked = (id: string, text: string, atS: number, o: { answer?: string; source?: 'materials' | 'ai'; forward?: boolean } = {}) => ({
  type: 'question_asked',
  question_id: id,
  text,
  asked_ms: atS * 1000,
  speaker: 'other',
  answer: o.answer ?? null,
  answer_source: o.source ?? null,
  forward: o.forward ?? false,
})
const other = (text: string, startS: number, turn: number) => ({ ...said(text, startS, turn), speaker: 'other' })

/** Maya is in Solution, pauses, and the next point (Traction, slide 4) comes up. */
const nextCue = () => events([said('So student couriers on e-bikes take it to any dorm in twenty minutes, no minimum.', 70, 3), pause(78, 3), cue('next', 'NEXT · SLIDE 4', 'Traction · 1,200 orders a week', 3, 4, 4)])

/** The Campus Crate run on the glasses, `elapsedS` in, with these lens messages. The lens holds still
 *  (auto-hide off): on Standard the mirror takes a cue down after 8 s, as the glasses do. */
function live(o: { elapsedS?: number; events?: GlassesEvent[]; view?: Partial<GlassesView>; lens?: (s: SubtextSettings) => void; state?: 'starting' | 'live' | 'ending' | 'ended'; error?: string } = {}) {
  return (w: ApiWorld) => {
    const started_at = new Date(Date.now() - (o.elapsedS ?? 83) * 1000).toISOString()
    w.glasses = { ...glassesReady(), ...o.view, run: { talk_id: CAMPUS, session_id: RUN_SESSION, state: o.state ?? 'live', started_at, ...(o.error ? { error: o.error } : {}) } }
    w.lensEvents[RUN_SESSION] = o.events ?? []
    w.settings[CAMPUS] = settingsDoc('standard', true, s => {
      s.lens.auto_hide_s = 0
      o.lens?.(s)
    })
  }
}

/** Move this frame's clock on, after the first poll: the screen's "lost" and "late" states are only
 *  reached by time (60 s without the glasses, 30 s without a review). */
function shiftClock(doc: Document, ms: number) {
  const win = doc.defaultView as (Window & typeof globalThis) | null
  if (!win) return
  const real = win.Date.now.bind(win.Date)
  win.Date.now = () => real() + ms
}

/** Click a button whose armed state undoes itself after 4 s (End; Hold to end by keyboard), and keep it
 *  armed: that 4 s timer is never set, so the frame holds still. */
async function clickAndHold(doc: Document, selector: string, text: string) {
  const el = await waitFor<HTMLElement>(doc, selector, text)
  const win = doc.defaultView as Window & typeof globalThis
  const real = win.setTimeout
  win.setTimeout = ((fn: TimerHandler, ms?: number, ...args: unknown[]) => (ms === 4000 ? 0 : real(fn, ms, ...args))) as unknown as typeof win.setTimeout
  try {
    el.click()
  } finally {
    win.setTimeout = real
  }
  await sleep(120)
}

// ── the rehearse-on-this-device Live screen ──────────────────────────────────

const rehearsing = (status: Partial<LiveStatus>) =>
  fakeSession({
    running: true,
    status: {
      sessionId: 'sess-rehearse',
      elapsedMs: 83_000,
      micSource: 'phone',
      levelDbfs: -22,
      mic: 'listening',
      gateway: 'open',
      notes: 'open',
      lastNote: 'Abhi · Slow down on traction',
      cue: 'Traction · 1,200 orders a week',
      mate: 'Abhi · Say the 41% repeat number',
      problem: null,
      ...status,
    },
  })

/** The G2 lens as the app wrote it (lens/layout.ts SLOTS): what rehearse mode draws in the browser. */
const g2Mirror = (): LensMirror => {
  const text = { label: 'NEXT · SLIDE 4', cue: 'Traction · 1,200 orders a week', mate: 'Abhi · Say the 41% repeat number', status: '' }
  return {
    slots: () => (['label', 'cue', 'mate', 'status'] as const).map(k => ({ spec: SLOTS[k], text: text[k], brightness: SLOTS[k].brightness })),
    onChange: () => () => {},
    input: () => {},
  }
}

// ── reviews ──────────────────────────────────────────────────────────────────

const ref = (k: number, excerpt?: string): SourceRefView => ({ ...slide(k), ...(excerpt ? { excerpt } : {}) })
const item = (text: string, atS: number | undefined, ids: string[], sources: SourceRefView[] = [], over: Partial<ReviewItem> = {}): ReviewItem => ({ text, ...(atS === undefined ? {} : { at_ms: atS * 1000 }), utterance_ids: ids, sources, ...over })
const line = (id: string, s: number, e: number, text: string, speaker: 'wearer' | 'other' | 'uncertain' = 'wearer') => ({ utterance_id: id, start_ms: s * 1000, end_ms: e * 1000, speaker, text })
/** A pacing entry as speech-service sends it now: status, window and slide. */
const sec = (id: string, title: string, k: number | null, planned: number | undefined, status: PacingEntry['status'], from?: number, to?: number): PacingEntry => ({
  section_id: id,
  title,
  ...(planned ? { planned_s: planned } : {}),
  actual_s: from !== undefined && to !== undefined ? to - from : 0,
  status,
  ...(k ? { ref: `slide ${k}`, source_id: DECK } : {}),
  ...(from !== undefined && to !== undefined ? { start_ms: from * 1000, end_ms: to * 1000 } : {}),
})
const skippedPoint = (sectionId: string, sectionTitle: string, label: string, summary: string, k: number, over: Partial<ReviewItem> = {}) =>
  item(`${label}: ${summary}`, undefined, [], [ref(k, summary)], { kind: 'skipped', section_id: sectionId, section_title: sectionTitle, label, summary, ...over })

/** Maya alone at a steady pace: over on Traction, Team skipped, a wrong figure said twice and one she fixed,
 *  a short Q&A at the end. Sections with a plan, one without (Q&A). */
function fullReview(sid: string): SessionReview {
  return {
    session_id: sid,
    transcript: [
      line('u1', 1, 12, 'Hi everyone, I’m Maya, and this is Campus Crate. Um, quick question: who here has run out of milk at eleven at night and just, like, gone to bed without it?'),
      line('u2', 13, 34, 'That’s most of us. Students spend more than three hours a week on errands. The nearest supermarket to our campus is two point four miles away, and sixty-eight percent of first-years don’t have a car. So people either sit on a bus for an hour, or they order from apps that charge them ten dollars in fees and still take an hour to show up.'),
      line('u3', 36, 55, 'So we built a dark store right on campus. It’s a small stockroom in the student union, open until two in the morning, stocked with exactly what students actually buy: snacks, milk, instant noodles, laundry pods, cold medicine, phone chargers, the stuff you need right now and not next Tuesday.'),
      line('u4', 56, 75, 'Student couriers on e-bikes take it to any dorm in twenty minutes. Delivery is a dollar ninety-nine, there’s no minimum order, and uh, you can pay with your campus card, which, you know, none of the big delivery apps let you do, and that matters a lot to first-years on a meal plan.'),
      line('u5', 77, 99, 'And it’s working. Um, we launched ten weeks ago, and four thousand one hundred students have signed up. That’s about a third of the undergrads on our campus, with zero paid marketing: just flyers in the dorms, a few RAs who love us, and a lot of word of mouth in group chats.'),
      line('u6', 106, 127, 'We’re doing about a thousand orders a week now, and forty-one percent of people order again within seven days. Like, the average basket is eighteen dollars, which is basically a real grocery run, not just a bag of chips at midnight, so people are actually replacing the supermarket trip with us.'),
      line('u7', 129, 147, 'So how do we make money? On every order we keep the dollar ninety-nine fee plus a twenty-two percent margin on the goods. After we pay the courier, that leaves us three dollars ten per order, and that number goes up as baskets get bigger.'),
      line('u8', 148, 165, 'Sorry, four dollars ten per order. Couriers are paid per drop, about six fifty on average, so they earn more than the campus library pays. Um, we break even at two thousand orders a week, and at the rate we’re growing that’s this spring, before we raise another dollar.'),
      line('u9', 167, 195, 'So here’s the ask. We’re raising five hundred thousand dollars pre-seed to open three more campuses by next fall. Um, two universities have already asked us to come, we know how to open a store in eight weeks because we just did it, and every new campus uses the same app, the same playbook and the same supplier. Thank you.'),
      line('u10', 198, 204, 'How many of those students actually come back and order again?', 'other'),
      line('u11', 205, 218, 'Forty-one percent order again within a week, and the ones who stick around order about three times a month, mostly late at night when nothing else is open.'),
      line('u12', 220, 226, 'And what does it cost you to get a new customer?', 'uncertain'),
      line('u13', 227, 235, 'Um, honestly almost nothing right now, it’s flyers and referrals. I’d have to get you the exact number.'),
    ],
    gaps: [{ from_ms: 100_000, to_ms: 105_000, reason: 'mic_stalled' }],
    review: {
      strengths: [
        item('Covered “Errands eat time” 2 s after the glasses showed it.', 13, ['u2'], [ref(2)], { kind: 'covered', section_id: 'sec-problem', point_id: 'pt-errands' }),
        item('Gave the exact figure for “No car”: 68% of first-years have no car.', 13, ['u2'], [ref(2)], { kind: 'figure', section_id: 'sec-problem', point_id: 'pt-nocar' }),
        item('Covered “Dark store on campus” right after the glasses showed it.', 36, ['u3'], [ref(3)], { kind: 'covered', section_id: 'sec-solution', point_id: 'pt-darkstore' }),
        item('Gave the exact figure: $1.99 delivery fee, no minimum.', 56, ['u4'], [ref(3)], { kind: 'figure', section_id: 'sec-solution', point_id: 'pt-fee' }),
        item('Gave the exact figure: 4,100 students signed up in 10 weeks.', 77, ['u5'], [ref(4)], { kind: 'figure', section_id: 'sec-traction', point_id: 'pt-signups' }),
        item('Said 2,000 orders a week (Break-even) 1 s after the glasses showed it.', 148, ['u8'], [ref(5)], { kind: 'figure', section_id: 'sec-model', point_id: 'pt-breakeven' }),
        item('Covered “The ask” right after the glasses showed it.', 167, ['u9'], [ref(7)], { kind: 'covered', section_id: 'sec-ask', point_id: 'pt-ask' }),
      ],
      pacing: [
        sec('sec-problem', 'Problem', 2, 40, 'spoken', 1, 35),
        sec('sec-solution', 'Solution', 3, 45, 'spoken', 36, 76),
        sec('sec-traction', 'Traction', 4, 45, 'spoken', 77, 128),
        sec('sec-model', 'Business model', 5, 40, 'spoken', 129, 166),
        sec('sec-team', 'Team', 6, 35, 'skipped'),
        sec('sec-ask', 'Ask', 7, 35, 'spoken', 167, 196),
        sec('sec-qa', 'Q&A', null, undefined, 'spoken', 198, 236),
      ],
      answered_questions: [item('“How many of those students actually come back and order again?” Asked 3:18, answered 3:25.', 198, ['u10', 'u11'], [ref(4, '41% order again within 7 days')], { kind: 'answered', asked_ms: 198_000, answered_ms: 205_000, question_id: 'q-repeat' })],
      open_questions: [item('“And what does it cost you to get a new customer?” Not answered.', 220, ['u12', 'u13'], [], { kind: 'open', asked_ms: 220_000, question_id: 'q-cac' })],
      missed_points: [
        item('You said “about a thousand orders a week”. Slide 4 says 1,200 orders a week. You said it 2 times.', 106, ['u6'], [ref(4, '1,200 orders a week')], { kind: 'wrong', said: 'about a thousand orders a week', says: '1,200 orders a week', repeat: 2, section_id: 'sec-traction', label: 'Orders' }),
        item('You said “three dollars ten per order”. Slide 5 says $4.10 contribution per order. You fixed it at 2:28.', 129, ['u7'], [ref(5, '$4.10 contribution per order')], { kind: 'wrong', said: 'three dollars ten per order', says: '$4.10 contribution per order', fixed_ms: 148_000, section_id: 'sec-model', label: 'Unit economics' }),
        item('You left out $18 average basket (Orders).', undefined, [], [ref(4, '$18 average basket')], { kind: 'figure_missing', label: 'Orders', says: '$18 average basket', section_id: 'sec-traction' }),
        skippedPoint('sec-traction', 'Traction', 'Repeat orders', '41% of students order again within 7 days.', 4, { touched: true }),
        skippedPoint('sec-team', 'Team', 'Couriers', '14 student couriers are on payroll.', 6),
        skippedPoint('sec-team', 'Team', 'Founders', 'Maya ran ops at a delivery startup; Abhi built the courier app.', 6),
        skippedPoint('sec-ask', 'Ask', 'Next', 'The second dark store opens in March.', 7),
      ],
    },
  }
}

/** The same run, said faster (k < 1) or slower (k > 1): every time stretched by k. */
function stretched(r: SessionReview, k: number): SessionReview {
  const t = (ms: number) => Math.round(ms * k)
  const opt = (ms?: number) => (ms === undefined ? undefined : t(ms))
  const at = (i: ReviewItem): ReviewItem => ({ ...i, at_ms: opt(i.at_ms), fixed_ms: opt(i.fixed_ms), asked_ms: opt(i.asked_ms), answered_ms: opt(i.answered_ms) })
  const rv = r.review
  return {
    ...r,
    transcript: r.transcript.map(l => ({ ...l, start_ms: t(l.start_ms), end_ms: t(l.end_ms) })),
    gaps: r.gaps.map(g => ({ ...g, from_ms: t(g.from_ms), to_ms: t(g.to_ms) })),
    review: {
      ...rv,
      pacing: rv.pacing.map(p => ({ ...p, actual_s: Math.round(p.actual_s * k), start_ms: opt(p.start_ms), end_ms: opt(p.end_ms) })),
      answered_questions: rv.answered_questions.map(at),
      open_questions: rv.open_questions.map(at),
      strengths: rv.strengths.map(at),
      missed_points: rv.missed_points.map(at),
    },
  }
}

const NOT_REACHED = (from: number): PacingEntry[] =>
  (
    [
      ['sec-problem', 'Problem', 2, 40],
      ['sec-solution', 'Solution', 3, 45],
      ['sec-traction', 'Traction', 4, 45],
      ['sec-model', 'Business model', 5, 40],
      ['sec-team', 'Team', 6, 35],
      ['sec-ask', 'Ask', 7, 35],
    ] as const
  )
    .slice(from)
    .map(([id, title, k, planned]) => sec(id, title, k, planned, 'not_reached'))

/** Seven seconds of a rehearsal, then End: stopped on the first slide, its two points not said. */
const shortReview = (sid: string): SessionReview => ({
  session_id: sid,
  transcript: [line('u1', 1, 8, 'Hi everyone, I’m Maya, and this is Campus Crate. Um, quick question:')],
  gaps: [],
  review: {
    strengths: [],
    pacing: [sec('sec-problem', 'Problem', 2, 40, 'spoken', 1, 8), ...NOT_REACHED(1)],
    answered_questions: [],
    open_questions: [],
    missed_points: [
      skippedPoint('sec-problem', 'Problem', 'Errands eat time', 'Students spend 3+ hours a week on grocery runs.', 2),
      skippedPoint('sec-problem', 'Problem', 'No car', '68% of first-years have no car.', 2),
    ],
  },
})

/** Nothing heard: no transcript, every section not reached (and, with `gap`, the connection dropped). */
const emptyReview = (sid: string, gap = false): SessionReview => ({
  session_id: sid,
  transcript: [],
  gaps: gap ? [{ from_ms: 2000, to_ms: 11_000, reason: 'network' }] : [],
  review: { strengths: [], pacing: NOT_REACHED(0), answered_questions: [], open_questions: [], missed_points: [] },
})

/** A review stored before items had a kind and pacing a status: read through the same page. */
const oldReview = (sid: string): SessionReview => {
  const r = fullReview(sid)
  return {
    ...r,
    transcript: r.transcript.slice(0, 6).map(l => ({ ...l, speaker: 'uncertain' as const })),
    gaps: [],
    review: {
      strengths: [item('Picked up “Traction · sign-ups” 3 s after the cue.', 77, ['u5'], [ref(4)]), item('Said the exact figure: $1.99 delivery fee, no minimum (Pricing).', 56, ['u4'], [ref(3)])],
      pacing: [
        { section_id: 'sec-problem', title: 'Problem', planned_s: 40, actual_s: 34 },
        { section_id: 'sec-solution', title: 'Solution', planned_s: 45, actual_s: 0 },
        { section_id: 'sec-traction', title: 'Traction', planned_s: 45, actual_s: 52 },
        { section_id: 'sec-model', title: 'Business model', planned_s: 40, actual_s: 0 },
        { section_id: 'sec-team', title: 'Team', planned_s: 35, actual_s: 0 },
        { section_id: 'sec-ask', title: 'Ask', planned_s: 35, actual_s: 0 },
      ],
      answered_questions: [],
      open_questions: [],
      missed_points: [
        item('You said "about a thousand orders a week" at 01:46; slide 4 says 1,200 orders a week.', 106, ['u6'], [ref(4, '1,200 orders a week')]),
        item('Orders · $18 average basket wasn’t said', undefined, ['u6'], [ref(4, '$18 average basket')]),
        item('Problem · Event website', undefined, [], [ref(2, 'campuscrate.example.app')]),
        item('Solution · Dark store on campus', undefined, [], [ref(3, '20-minute delivery to any dorm')]),
        item('Solution · Pricing', undefined, [], [ref(3, '$1.99 delivery fee, no minimum')]),
        item('Business model · Unit economics', undefined, [], [ref(5, '$4.10 contribution per order')]),
        item('Team · Couriers', undefined, [], [ref(6, '14 student couriers on payroll')]),
        item('Ask · Pre-seed', undefined, [], [ref(7, '$500K pre-seed')]),
      ],
    },
  }
}

const minAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString()
type Note = SessionNotes['notes'][number]
const note = (id: string, text: string, state: string, minutesAgo: number, revisions = 1): Note => ({
  note_id: id,
  sender: 'Abhi',
  text,
  revision: revisions,
  state,
  created_at: minAgo(minutesAgo),
  revisions: Array.from({ length: revisions }, (_, i) => ({ revision: i + 1, text })),
})
/** The session as GET /sessions/:sid/notes has it: `lengthS` long, ended 3 minutes ago. */
const notesFor = (sid: string, lengthS: number, notes: Note[]): SessionNotes => ({
  session: { session_id: sid, talk_id: CAMPUS, state: 'ended', started_at: minAgo(3 + lengthS / 60), ended_at: minAgo(3) },
  notes,
})
const TEAM_NOTES = [note('tg-a', 'Slow down on traction', 'shown', 5), note('tg-b', 'Say the 41% repeat number', 'spoken', 4, 2)]

/** A review (null: still pending) and its session on the laptop; Notion set up. */
const withReview = (sid: string, review: SessionReview | null, o: { lengthS?: number; notes?: Note[]; simulated?: boolean } = {}) => (w: ApiWorld) => {
  w.reviews[sid] = review ? { pending: false, ...(o.simulated ? { simulated: true } : {}), review } : { pending: true }
  w.notes[sid] = notesFor(sid, o.lengthS ?? 236, o.notes ?? TEAM_NOTES)
  w.notion = { configured: true }
}

const REVIEW = `#/review/${RUN_SESSION}`

// ── the states ───────────────────────────────────────────────────────────────

export const states: DesignState[] = [
  // Glasses live (#/glasses/:id): before the first answer.
  {
    id: 'glasses-connecting',
    group: 'live-review',
    title: 'Glasses live · connecting',
    route: GLASSES,
    api: w => void w.routes.push({ method: 'GET', path: '/talks/:id/glasses', reply: 'hang' }),
    note: 'The first poll never answers, so the frame never reports ready: the canvas shows it after its 8 s fallback.',
  },
  {
    id: 'glasses-laptop-unreachable',
    group: 'live-review',
    title: 'Glasses live · can’t reach the laptop',
    route: GLASSES,
    api: w => void w.routes.push({ method: 'GET', path: '/talks/:id/glasses', reply: 'offline' }),
    note: 'The poll fails before any answer; it retries twice a second.',
  },
  {
    id: 'glasses-idle',
    group: 'live-review',
    title: 'Glasses live · nothing running',
    route: GLASSES,
    note: 'Glasses connected, no run for this pitch.',
  },
  {
    id: 'glasses-starting',
    group: 'live-review',
    title: 'Waiting for the glasses',
    route: GLASSES,
    api: live({ state: 'starting', elapsedS: 2 }),
  },
  {
    id: 'glasses-start-failed',
    group: 'live-review',
    title: 'Glasses didn’t start',
    route: GLASSES,
    api: live({ state: 'starting', elapsedS: 20, error: NOT_STARTED }),
    note: 'notes-service gave up waiting (its NOT_STARTED text).',
  },

  // Glasses live: the pitch running.
  {
    id: 'glasses-live-no-cue',
    group: 'live-review',
    title: 'Live · no cue yet',
    route: GLASSES,
    api: live({ elapsedS: 23, events: events([said('Hi everyone, I’m Maya, and this is Campus Crate.', 1, 1)]) }),
    note: 'Standard settings: the status line shows only problems, so the lens is blank.',
  },
  {
    id: 'glasses-live-next',
    group: 'live-review',
    title: 'Live · NEXT cue on the lens',
    route: GLASSES,
    api: live({ elapsedS: 83, events: nextCue() }),
    note: 'Auto-hide off, so the cue stays (Standard hides it after 8 s).',
  },
  {
    id: 'glasses-live-answer',
    group: 'live-review',
    title: 'Live · ANSWER to a question',
    route: GLASSES,
    api: live({
      elapsedS: 112,
      events: events([said('How many of those students actually come back and order again?', 104, 5), pause(111, 5), cue('answer', 'ANSWER · SLIDE 4', 'Repeat orders · 41% within 7 days', 5, 8, 4)]),
    }),
  },
  {
    id: 'glasses-live-check',
    group: 'live-review',
    title: 'Live · CHECK a wrong number',
    route: GLASSES,
    api: live({
      elapsedS: 109,
      events: events([said('We’re doing about a thousand orders a week now.', 102, 4), pause(108, 4), cue('contradiction', 'CHECK · SLIDE 4', 'Deck says · 1,200 orders a week', 4, 9, 4)]),
    }),
  },
  {
    id: 'glasses-live-time',
    group: 'live-review',
    title: 'Live · TIME on the status line',
    route: GLASSES,
    api: live({
      elapsedS: 210,
      events: events([
        said('Couriers are paid per drop, about six fifty on average.', 200, 7),
        pause(206, 7),
        cue('timing', 'TIME', '30 s left · move to ask', 7, 3),
        cue('next', 'NEXT · SLIDE 7', 'The ask · $500K pre-seed', 7, 4, 7),
      ]),
    }),
    note: 'A timing cue sits on the status line under the main cue; it shows even with “only problems”.',
  },
  {
    id: 'glasses-live-timer',
    group: 'live-review',
    title: 'Live · timer in the lens corner',
    route: GLASSES,
    api: live({
      elapsedS: 83,
      events: events([pitchClock(83), said('So student couriers on e-bikes take it to any dorm in twenty minutes, no minimum.', 70, 3), pause(78, 3), cue('next', 'NEXT · SLIDE 4', 'Traction · 1,200 orders a week', 3, 4, 4)]),
    }),
    note: 'Timer on the lens: Time left. 2:37 of the 4:00 left, ticking each second between the clock messages.',
  },
  {
    id: 'glasses-live-over-time',
    group: 'live-review',
    title: 'Live · over time',
    route: GLASSES,
    api: live({
      elapsedS: 272,
      events: events([
        pitchClock(272),
        said('And with the pilot we learned that couriers want fixed shifts.', 262, 9),
        pause(268, 9),
        cue('timing', 'TIME', 'Over 0:30 · wrap up', 9, 3),
        cue('next', 'NEXT · SLIDE 7', 'The ask · $500K pre-seed', 9, 4, 7),
      ]),
    }),
    note: 'Past the 4:00 limit: “+0:32” bold in the corner, and a reminder every 30 s on the status line (it shows even with “only problems”).',
  },
  {
    id: 'glasses-live-qa-answer',
    group: 'live-review',
    title: 'Live · Q&A, answered',
    route: GLASSES,
    api: live({
      elapsedS: 268,
      events: events([
        pitchClock(268, 236),
        other('How many of those students actually come back and order again?', 258, 11),
        asked('q-repeat', 'How many of those students actually come back and order again?', 258, { answer: 'Repeat orders · 41% within 7 days', source: 'materials' }),
        pause(264, 11),
        cue('answer', 'ANSWER · SLIDE 4', 'Repeat orders · 41% within 7 days', 11, 8, 4),
      ]),
    }),
    note: 'After “Any questions?”: the lens counts Q&A, no next line. The question and the answer from the deck are on the phone too.',
  },
  {
    id: 'glasses-live-qa-ai',
    group: 'live-review',
    title: 'Live · Q&A, AI answer',
    route: GLASSES,
    api: live({
      elapsedS: 290,
      events: events([
        pitchClock(290, 236),
        other('Why would a student pay for delivery when the store is right there?', 280, 12),
        asked('q-why', 'Why would a student pay for delivery when the store is right there?', 280),
        pause(285, 12),
        asked('q-why', 'Why would a student pay for delivery when the store is right there?', 280, { answer: 'The nearest store is 2.4 miles away and 68% of first-years have no car.', source: 'ai' }),
        cue('answer', 'ANSWER · SLIDE 2', 'The nearest store is 2.4 miles away and 68% of first-years have no car.', 12, 8, 2),
      ]),
    }),
    note: 'No keyword match, so the AI wrote a short answer from the deck and script (the ANSWER cue updates in place when it lands).',
  },
  {
    id: 'glasses-live-qa-team',
    group: 'live-review',
    title: 'Live · Q&A, sent to your team',
    route: GLASSES,
    api: live({
      elapsedS: 310,
      events: events([
        pitchClock(310, 236),
        other('Who are your competitors on other campuses?', 300, 13),
        asked('q-rivals', 'Who are your competitors on other campuses?', 300),
        pause(306, 13),
        cue('answer', 'ANSWER', 'Not in your materials · asked your team', 13, 8),
        asked('q-rivals', 'Who are your competitors on other campuses?', 300, { forward: true }),
      ]),
    }),
    note: 'Neither the deck nor the AI could answer: the question went to the team on Telegram. A reply shows on the lens as a teammate note.',
  },
  {
    id: 'glasses-live-cue-hidden',
    group: 'live-review',
    title: 'Live · cue hidden',
    route: GLASSES,
    api: live({ elapsedS: 83, events: nextCue() }),
    after: async d => {
      await waitFor(d, '.lens-cue', 'Traction')
      await click(d, 'button[aria-label="Hide cue"]')
    },
    note: 'After a press on Hide cue.',
  },
  {
    id: 'glasses-live-large-text',
    group: 'live-review',
    title: 'Live · extra-large text at the top',
    route: GLASSES,
    api: live({
      elapsedS: 83,
      events: nextCue(),
      lens: s => {
        s.lens.text_size = 'xl'
        s.lens.position = 'top'
        s.lens.brightness = 'bright'
      },
    }),
    note: 'Lens settings: text XL, position top, bright.',
  },
  {
    id: 'glasses-live-end-armed',
    group: 'live-review',
    title: 'Live · End pressed once (keyboard)',
    route: GLASSES,
    api: live({ elapsedS: 83, events: nextCue() }),
    after: d => clickAndHold(d, 'button.ph-hold', 'Hold to end'),
    note: 'A keyboard press asks for a second one (a finger holds instead). Held here; the app resets it after 4 s.',
  },
  {
    id: 'glasses-live-holding',
    group: 'live-review',
    title: 'Live · holding End',
    route: GLASSES,
    api: live({ elapsedS: 83, events: nextCue() }),
    after: async d => {
      const b = await waitFor(d, 'button.ph-hold', 'Hold to end')
      b.classList.add('holding')
      await sleep(700)
    },
    note: 'A finger on Hold to end: the bar fills over 0.6 s, then the pitch ends. Shown filled, without ending.',
  },

  // Glasses live: something wrong mid-pitch.
  {
    id: 'glasses-live-cues-offline',
    group: 'live-review',
    title: 'Live · cues offline',
    route: GLASSES,
    api: live({ elapsedS: 95, events: events([said('And it’s working.', 88, 4), { type: 'service_status', state: 'down', reason: 'transcription' }]) }),
    note: 'speech-service says transcription is down.',
  },
  {
    id: 'glasses-live-reconnecting',
    group: 'live-review',
    title: 'Live · glasses reconnecting',
    route: GLASSES,
    api: live({ elapsedS: 83, events: nextCue(), view: { connected: false, device: null } }),
  },
  {
    id: 'glasses-live-lost',
    group: 'live-review',
    title: 'Live · glasses lost',
    route: GLASSES,
    api: live({ elapsedS: 40, events: nextCue(), view: { connected: false, device: null } }),
    after: async d => {
      await waitFor(d, '.lv-clock')
      shiftClock(d, 61_000)
      await waitFor(d, '.lv-chip .ui-pill', 'Glasses lost')
    },
    note: 'Gone for 60 s: the frame’s clock is moved on 61 s after the first poll.',
  },
  {
    id: 'glasses-live-cue-server-down',
    group: 'live-review',
    title: 'Live · cue server unreachable',
    route: GLASSES,
    api: live({ elapsedS: 83, events: nextCue(), view: { link: 'offline', connected: false, device: null } }),
    note: 'notes-service lost speech-service, so it can’t see the glasses either.',
  },
  {
    id: 'glasses-live-laptop-down',
    group: 'live-review',
    title: 'Live · laptop unreachable',
    route: GLASSES,
    api: w => {
      live({ elapsedS: 83, events: nextCue() })(w)
      let polls = 0
      w.routes.push({ method: 'GET', path: '/talks/:id/glasses', reply: () => (polls++ === 0 ? undefined : 'offline') })
    },
    note: 'The first poll answers, the rest fail: the screen keeps the last lens.',
  },
  {
    id: 'glasses-live-over-time',
    group: 'live-review',
    title: 'Live · over the time limit',
    route: GLASSES,
    api: live({
      elapsedS: 265,
      events: events([said('We’re raising five hundred thousand dollars pre-seed.', 255, 9), pause(262, 9), cue('timing', 'TIME', 'Time up · ask', 9, 3)]),
    }),
    note: '4 min limit, 4:25 in.',
  },

  // Glasses live: after End.
  {
    id: 'glasses-ending',
    group: 'live-review',
    title: 'Building your review',
    route: GLASSES,
    api: live({ state: 'ending', elapsedS: 236 }),
    note: 'No review yet. With one, the screen opens it by itself.',
  },
  {
    id: 'glasses-review-late',
    group: 'live-review',
    title: 'Review not ready',
    route: GLASSES,
    api: live({ state: 'ended', elapsedS: 236 }),
    after: async d => {
      await waitFor(d, '.ui-title', 'Building your review')
      shiftClock(d, 31_000)
      await waitFor(d, '.ui-empty-title', 'Review not ready', 15000)
    },
    note: '30 s without a review: the frame’s clock is moved on 31 s.',
  },

  // Rehearse on this device (#/live): the live screen driven by this browser's own session.
  {
    id: 'live-rehearsal-no-cue',
    group: 'live-review',
    title: 'Rehearsal · no cue yet',
    route: '#/live',
    opts: { session: rehearsing({ elapsedMs: 21_000, cue: null, mate: null, lastNote: '' }) },
  },
  {
    id: 'live-rehearsal-cue',
    group: 'live-review',
    title: 'Rehearsal · cue and teammate note',
    route: '#/live',
    opts: { session: rehearsing({}) },
  },
  {
    id: 'live-rehearsal-g2-lens',
    group: 'live-review',
    title: 'Rehearsal · G2 lens drawn',
    route: '#/live',
    opts: { session: rehearsing({}), lensMirror: g2Mirror() },
    note: 'With a lens mirror (the G2 app in this browser): the 576×288 lens from the glyph atlas.',
  },
  {
    id: 'live-rehearsal-mic-lost',
    group: 'live-review',
    title: 'Rehearsal · mic disconnected',
    route: '#/live',
    opts: { session: rehearsing({ mic: 'mic_disconnected', problem: 'Mic disconnected', gateway: 'connecting', levelDbfs: -90, cue: null, mate: null }) },
  },
  {
    id: 'live-rehearsal-end-armed',
    group: 'live-review',
    title: 'Rehearsal · End tapped once',
    route: '#/live',
    opts: { session: rehearsing({}) },
    after: d => clickAndHold(d, 'button.danger', 'End'),
    note: 'Held armed here; the app resets it after 4 s.',
  },
  {
    id: 'live-past',
    group: 'live-review',
    title: 'Past pitches · nothing running',
    route: '#/live',
    note: 'Where “Past pitches” goes: two earlier runs of Campus Crate.',
  },

  // The review (#/review/:sid).
  {
    id: 'review-pending',
    group: 'live-review',
    title: 'Review · not ready yet',
    route: REVIEW,
    api: withReview(RUN_SESSION, null),
    note: 'Asks again every 2 s.',
  },
  {
    id: 'review-full',
    group: 'live-review',
    title: 'Review · full',
    route: REVIEW,
    api: withReview(RUN_SESSION, fullReview(RUN_SESSION)),
    after: async d => {
      for (const id of ['good', 'numbers', 'skipped', 'questions', 'sections']) await open(d, `details[data-fold="${id}"]`)
    },
    note: 'Over on Traction, Team skipped, a wrong figure said twice and one fixed, an open question, a mic gap. Folds opened.',
  },
  {
    id: 'review-at-moment',
    group: 'live-review',
    title: 'Review · opened at a moment',
    route: `${REVIEW}?at=106000`,
    api: withReview(RUN_SESSION, fullReview(RUN_SESSION)),
    note: 'From the 1:46 link: that transcript line is marked. The app also scrolls it to the middle; a frame shows the whole page, so it doesn’t here (frame.ts).',
  },
  {
    id: 'review-fast',
    group: 'live-review',
    title: 'Review · pace too fast',
    route: '#/review/sess-campus-fast',
    api: withReview('sess-campus-fast', stretched(fullReview('sess-campus-fast'), 0.7), { lengthS: 165 }),
  },
  {
    id: 'review-slow',
    group: 'live-review',
    title: 'Review · pace too slow',
    route: '#/review/sess-campus-slow',
    api: withReview('sess-campus-slow', stretched(fullReview('sess-campus-slow'), 1.5), { lengthS: 354 }),
    after: async d => {
      await open(d, 'details[data-fold="sections"]')
    },
    note: 'Over the limit; Time by section shows each section’s pace.',
  },
  {
    id: 'review-stopped-early',
    group: 'live-review',
    title: 'Review · stopped early',
    route: '#/review/sess-campus-short',
    api: withReview('sess-campus-short', shortReview('sess-campus-short'), { lengthS: 12, notes: [] }),
    after: async d => {
      await open(d, 'details[data-fold="skipped"]')
      await open(d, 'details[data-fold="sections"]')
    },
    note: 'Stopped on slide 2: the line says so, the Time pill says “of 4:00”, its two points are grouped, the rest is one Not reached row.',
  },
  {
    id: 'review-nothing-heard',
    group: 'live-review',
    title: 'Review · nothing heard',
    route: '#/review/sess-campus-empty',
    api: withReview('sess-campus-empty', emptyReview('sess-campus-empty'), { lengthS: 11, notes: [] }),
    note: 'No transcript: no tiles or folds, only what happened.',
  },
  {
    id: 'review-nothing-heard-gap',
    group: 'live-review',
    title: 'Review · nothing heard, audio lost',
    route: '#/review/sess-campus-gap',
    api: withReview('sess-campus-gap', emptyReview('sess-campus-gap', true), { lengthS: 11 }),
    note: 'The connection dropped: says when, and keeps the teammates’ notes.',
  },
  {
    id: 'review-old',
    group: 'live-review',
    title: 'Review · stored before the new layout',
    route: '#/review/sess-campus-old',
    api: withReview('sess-campus-old', oldReview('sess-campus-old'), { lengthS: 128, notes: [] }),
    after: async d => {
      for (const id of ['good', 'numbers', 'skipped', 'sections']) await open(d, `details[data-fold="${id}"]`)
    },
    note: 'No kinds, no section status: points grouped by section from their text, the website left out, sections after Traction one Not reached row.',
  },
  {
    id: 'review-team',
    group: 'live-review',
    title: 'Review · a teammate’s part',
    route: `#/review/${PAST_SESSION}`,
    after: async d => {
      await open(d, 'details[data-fold="team"]')
      await open(d, 'details[data-fold="questions"]')
    },
    note: 'Abhi presented the second half: his section times are marked, and what he left out is under Teammates’ parts.',
  },
  {
    id: 'review-simulated',
    group: 'live-review',
    title: 'Review · sample',
    route: REVIEW,
    api: withReview(RUN_SESSION, fullReview(RUN_SESSION), { simulated: true }),
  },
  {
    id: 'review-notion-saved',
    group: 'live-review',
    title: 'Review · saved to Notion',
    route: REVIEW,
    api: withReview(RUN_SESSION, fullReview(RUN_SESSION)),
    after: async d => {
      await click(d, 'button[aria-label="More"]')
      await click(d, 'button.ui-menu-item', 'Save to Notion')
      await waitFor(d, '[role=status]', 'Saved to Notion')
    },
    note: 'After ⋯ › “Save to Notion” (Notion set up on the laptop): the link to the page.',
  },
  {
    id: 'review-delete-armed',
    group: 'live-review',
    title: 'Review · delete tapped once',
    route: REVIEW,
    api: withReview(RUN_SESSION, fullReview(RUN_SESSION)),
    after: async d => {
      await click(d, 'button[aria-label="More"]')
      await click(d, 'button.ui-menu-item.danger', 'Delete this pitch')
    },
  },
  {
    id: 'review-not-on-phone',
    group: 'live-review',
    title: 'Review · pitch not found',
    route: '#/review/sess-deleted',
    note: 'The laptop has no such session (deleted).',
  },
]
