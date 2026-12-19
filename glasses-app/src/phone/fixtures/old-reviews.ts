// Two stored reviews in the OLD shape (before items had `kind` and pacing had `status`), made up for tests.
// They copy the shape of two real ones: a 12 s run where nothing was heard, and a 39 s run that stopped on
// slide 1 of a 15-slide deck (slide 14 has no section). The words are invented; no real pitch is kept here.
import type { ReviewItem, SessionNotes, SessionReview } from '../api'

export const DECK_ID = 'src-fixture'
export const TALK_ID = 'talk-fixture'

const TITLES: Array<[number, string, number]> = [
  [1, 'Cut the line before it forms.', 15],
  [2, 'Two ordinary mornings.', 23],
  [3, 'One queue. Five counters. One wait.', 10],
  [4, 'How Bridge books a slot', 27],
  [5, 'The bakery, rebuilt', 28],
  [6, 'Guessing waits. Bridge measures.', 35],
  [7, 'The partner stack', 17],
  [8, 'Maps join the dots', 22],
  [9, 'Every visit, on record', 32],
  [10, 'The history remembers it all.', 15],
  [11, 'Forecasts investigate', 20],
  [12, 'A second check on the work', 33],
  [13, "What's next", 14],
  [15, 'Book the slot before you leave.', 9],
]

/** Each section's points, as the old server named them ("<section title> · <label>"). */
const LABELS: Record<number, Array<[string, string]>> = {
  1: [
    ['Core promise', 'Cut the line before it forms.'],
    ['Hackathon entry', 'Open City Hackathon\n2026 · Track 2'],
    ['Website', 'Bridge bridge-demo.example.app'],
  ],
  2: [
    ['Morning pattern', 'Two ordinary mornings.\nTwo long queues.'],
    ['Bakery queue', 'Bakery, Mar 2025: one late delivery\ndoubled the queue.'],
  ],
  3: [['Hidden wait', 'One slow counter held up four others.']],
  4: [
    ['Pick a slot', 'Pick a slot\nThe app offers the next free one.'],
    ['Code decides', 'Fixed rules decide the order.'],
  ],
  5: [['Rebuilt queue', 'We rebuilt one morning from receipts.']],
  6: [['Measure, not guess', 'Bridge measures each counter.']],
  7: [['Partner role', 'Three partners supply the data.']],
  8: [['Maps role', 'Maps give walking times.']],
  9: [['Visit trace', 'Each visit is kept with its times.']],
  10: [['Check memory', 'Past mornings inform the next.']],
  11: [['Forecast usage', 'Forecasts pick the busy hours.']],
  12: [['Second reviewer', 'A second model checks each plan.']],
  13: [['Roadmap', 'Next: three more shops.']],
  15: [['Closing ask', 'Book the slot before you leave.']],
}

const src = (slide: number, excerpt: string) => ({ source_id: DECK_ID, revision: 1, ref: `slide ${slide}`, excerpt })
const missed = (slides: number[], skip: string[] = []): ReviewItem[] =>
  TITLES.filter(([n]) => slides.includes(n)).flatMap(([n, title]) =>
    LABELS[n].filter(([label]) => !skip.includes(label)).map(([label, excerpt]) => ({ text: `${title} · ${label}`, utterance_ids: [], sources: [src(n, excerpt)] })),
  )
const pacing = (actual: Record<number, number> = {}) => TITLES.map(([n, title, planned]) => ({ section_id: `sec-${DECK_ID}-slide-${n}`, title, planned_s: planned, actual_s: actual[n] ?? 0 }))
const ALL = TITLES.map(([n]) => n)

/** 12 s, nothing heard: every point of every section listed as missed, every section 0 s. */
export function oldNothingHeard(): SessionReview {
  return {
    session_id: 'rk-fixture-1',
    transcript: [],
    gaps: [],
    review: { strengths: [], pacing: pacing(), answered_questions: [], open_questions: [], missed_points: missed(ALL) },
  }
}

/** 39 s, stopped on slide 1: one line picked up after a cue, every later section 0 s, every speaker unknown. */
export function oldStoppedEarly(): SessionReview {
  const u = (id: string, s: number, e: number, text: string) => ({ utterance_id: id, start_ms: s, end_ms: e, speaker: 'uncertain' as const, text })
  return {
    session_id: 'rk-fixture-2',
    transcript: [
      u('u-1', 5740, 6860, 'So now'),
      u('u-2', 9760, 11520, 'so this is Bridge, and'),
      u('u-3', 17300, 27820, 'Cut the line before it forms. Core promise. So how this actually works is we watched two bakeries and the biggest thing that we saw is that'),
      u('u-4', 31880, 34820, 'It cuts the line before it forms.'),
    ],
    gaps: [],
    review: {
      strengths: [{ text: 'Picked up “Cut the line before it forms. · core promise” 4 s after the cue.', at_ms: 17300, utterance_ids: ['u-3'], sources: [src(1, 'Cut the line before it forms.')] }],
      pacing: pacing({ 1: 10.5 }),
      answered_questions: [],
      open_questions: [],
      missed_points: missed(ALL, ['Core promise']),
    },
  }
}

/** The session each was stored with: ended, 11.9 s and 38.8 s long. */
export function oldSession(sessionId: string, lengthMs: number): SessionNotes {
  const started = Date.parse('2026-12-19T01:13:15.572Z')
  return { session: { session_id: sessionId, talk_id: TALK_ID, state: 'ended', started_at: new Date(started).toISOString(), ended_at: new Date(started + lengthMs).toISOString() }, notes: [] }
}
