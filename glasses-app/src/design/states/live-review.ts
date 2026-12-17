// Design states: Live & review. Each is a DesignState (../types.ts) over the base world (../world.ts).
// In the order a speaker meets them: the glasses live screen (#/glasses/:id, glasses-live.ts) from
// "Connecting…" to "Building your review…", the rehearse-on-this-device Live screen (#/live, live.ts),
// then the review (#/review/:sid, review.ts + metrics.ts) in each of its looks.
import type { SubtextSettings } from '../../contract/settings'
import { SLOTS } from '../../lens/layout'
import type { GlassesEvent, GlassesView, ReviewItem, SessionNotes, SessionReview, SourceRefView } from '../../phone/api'
import type { LensMirror } from '../../phone/g2-lens'
import type { LiveStatus } from '../../phone/live'
import { click, fakeSession, sleep, waitFor } from '../helpers'
import type { DesignState } from '../types'
import { CAMPUS, DECK, MAYA, RUN_SESSION, glassesReady, settingsDoc, type ApiWorld } from '../world'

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
const item = (text: string, atS: number | undefined, ids: string[], sources: SourceRefView[] = []): ReviewItem => ({ text, ...(atS === undefined ? {} : { at_ms: atS * 1000 }), utterance_ids: ids, sources })
const line = (id: string, s: number, e: number, text: string, speaker: 'wearer' | 'other' | 'uncertain' = 'wearer') => ({ utterance_id: id, start_ms: s * 1000, end_ms: e * 1000, speaker, text })

/** Maya alone at a steady pace: over on Traction, Team skipped, two figures wrong, a short Q&A at the end.
 *  Sections with a plan, one without (Q&A) and one not reached (Team). */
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
      line('u8', 148, 165, 'Couriers are paid per drop, about six fifty on average, so they earn more than the campus library pays. Um, we break even at two thousand orders a week, and at the rate we’re growing that’s this spring, before we raise another dollar.'),
      line('u9', 167, 195, 'So here’s the ask. We’re raising five hundred thousand dollars pre-seed to open three more campuses by next fall. Um, two universities have already asked us to come, we know how to open a store in eight weeks because we just did it, and every new campus uses the same app, the same playbook and the same supplier. Thank you.'),
      line('u10', 198, 204, 'How many of those students actually come back and order again?', 'other'),
      line('u11', 205, 218, 'Forty-one percent order again within a week, and the ones who stick around order about three times a month, mostly late at night when nothing else is open.'),
      line('u12', 220, 226, 'And what does it cost you to get a new customer?', 'uncertain'),
      line('u13', 227, 235, 'Um, honestly almost nothing right now, it’s flyers and referrals. I’d have to get you the exact number.'),
    ],
    gaps: [{ from_ms: 100_000, to_ms: 105_000, reason: 'mic_stalled' }],
    review: {
      strengths: [
        item('Opened with a question the room could answer before the first slide.', 1, ['u1']),
        item('The ask was one sentence: $500K for three more campuses by next fall.', 167, ['u9'], [ref(7)]),
      ],
      pacing: [
        { section_id: 'sec-problem', title: 'Problem', planned_s: 40, actual_s: 34 },
        { section_id: 'sec-solution', title: 'Solution', planned_s: 45, actual_s: 41 },
        { section_id: 'sec-traction', title: 'Traction', planned_s: 45, actual_s: 52 },
        { section_id: 'sec-model', title: 'Business model', planned_s: 40, actual_s: 38 },
        { section_id: 'sec-team', title: 'Team', planned_s: 35, actual_s: 0 },
        { section_id: 'sec-ask', title: 'Ask', planned_s: 35, actual_s: 30 },
        { section_id: 'sec-qa', title: 'Q&A', actual_s: 40 },
      ],
      answered_questions: [item('How many students order again? · 41% within a week.', 198, ['u10', 'u11'], [ref(4, '41% order again within 7 days')])],
      open_questions: [item('What does it cost to get a new customer? · Not in your deck: have a number ready.', 220, ['u12', 'u13'])],
      missed_points: [
        item('You said "about a thousand orders a week" at 01:46; slide 4 says 1,200 orders a week.', 106, ['u6'], [ref(4, '1,200 orders a week')]),
        item('You said "three dollars ten per order" at 02:09; slide 5 says $4.10 contribution per order.', 129, ['u7'], [ref(5, '$4.10 contribution per order')]),
        item('Team · 14 student couriers on payroll.', undefined, [], [ref(6, '14 student couriers on payroll')]),
        item('Next · second dark store opening in March.', undefined, [], [ref(7, 'Opening our second dark store in March')]),
      ],
    },
  }
}

const mmss = (ms: number) => `${String(Math.floor(ms / 60_000)).padStart(2, '0')}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`

/** The same run, said faster (k < 1) or slower (k > 1): every time stretched by k. */
function stretched(r: SessionReview, k: number): SessionReview {
  const t = (ms: number) => Math.round(ms * k)
  // The wrong-number lines name their moment in their text: keep it in step.
  const at = (i: ReviewItem): ReviewItem => (i.at_ms === undefined ? i : { ...i, at_ms: t(i.at_ms), text: i.text.replace(` at ${mmss(i.at_ms)};`, ` at ${mmss(t(i.at_ms))};`) })
  const rv = r.review
  return {
    ...r,
    transcript: r.transcript.map(l => ({ ...l, start_ms: t(l.start_ms), end_ms: t(l.end_ms) })),
    gaps: r.gaps.map(g => ({ ...g, from_ms: t(g.from_ms), to_ms: t(g.to_ms) })),
    review: {
      ...rv,
      pacing: rv.pacing.map(p => ({ ...p, actual_s: Math.round(p.actual_s * k) })),
      answered_questions: rv.answered_questions.map(at),
      open_questions: rv.open_questions.map(at),
      strengths: rv.strengths.map(at),
      missed_points: rv.missed_points.map(at),
    },
  }
}

/** Seven seconds of a rehearsal, then End: too short to time. */
const shortReview = (sid: string): SessionReview => ({
  session_id: sid,
  transcript: [line('u1', 1, 8, 'Hi everyone, I’m Maya, and this is Campus Crate. Um, quick question:')],
  gaps: [],
  review: {
    strengths: [],
    pacing: [
      { section_id: 'sec-problem', title: 'Problem', planned_s: 40, actual_s: 7 },
      { section_id: 'sec-solution', title: 'Solution', planned_s: 45, actual_s: 0 },
      { section_id: 'sec-traction', title: 'Traction', planned_s: 45, actual_s: 0 },
      { section_id: 'sec-model', title: 'Business model', planned_s: 40, actual_s: 0 },
      { section_id: 'sec-team', title: 'Team', planned_s: 35, actual_s: 0 },
      { section_id: 'sec-ask', title: 'Ask', planned_s: 35, actual_s: 0 },
    ],
    answered_questions: [],
    open_questions: [],
    missed_points: [item('Traction · 1,200 orders a week.', undefined, [], [ref(4, '1,200 orders a week')]), item('The ask · $500K pre-seed.', undefined, [], [ref(7, '$500K pre-seed')])],
  },
})

const emptyReview = (sid: string): SessionReview => ({ session_id: sid, transcript: [], gaps: [], review: { strengths: [], pacing: [], answered_questions: [], open_questions: [], missed_points: [] } })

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
    note: 'Over on Traction, Team skipped, two wrong figures, an open question, a mic gap, Notion set up.',
  },
  {
    id: 'review-at-moment',
    group: 'live-review',
    title: 'Review · opened at a moment',
    route: `${REVIEW}?at=106000`,
    api: withReview(RUN_SESSION, fullReview(RUN_SESSION)),
    note: 'From the 01:46 link: that transcript line is marked. The app also scrolls it to the middle; a frame shows the whole page, so it doesn’t here (frame.ts).',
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
  },
  {
    id: 'review-too-short',
    group: 'live-review',
    title: 'Review · too short to time',
    route: '#/review/sess-campus-short',
    api: withReview('sess-campus-short', shortReview('sess-campus-short'), { lengthS: 12, notes: [] }),
  },
  {
    id: 'review-empty',
    group: 'live-review',
    title: 'Review · nothing in it',
    route: '#/review/sess-campus-empty',
    api: withReview('sess-campus-empty', emptyReview('sess-campus-empty'), { lengthS: 40, notes: [] }),
    note: 'Nothing was heard: each section shows its empty text, and there is no teammates’ card.',
  },
  {
    id: 'review-simulated',
    group: 'live-review',
    title: 'Review · simulated assistant',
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
      await click(d, 'button.ui-menu-item', 'Save debrief to Notion')
      await waitFor(d, '[role=status]', 'Saved to Notion')
    },
    note: 'After ⋯ › “Save debrief to Notion” (Notion set up on the laptop): the link to the page.',
  },
  {
    id: 'review-delete-armed',
    group: 'live-review',
    title: 'Review · delete tapped once',
    route: REVIEW,
    api: withReview(RUN_SESSION, fullReview(RUN_SESSION)),
    after: async d => {
      await click(d, 'button[aria-label="More"]')
      await click(d, 'button.ui-menu-item.danger', 'Delete this talk')
    },
  },
  {
    id: 'review-not-on-phone',
    group: 'live-review',
    title: 'Review · talk not on this phone',
    route: '#/review/sess-deleted',
    note: 'The laptop has no such session (deleted, or never reached it).',
  },
]
