// The review sorted into its folds: by `kind` for new reviews, by the old wording for stored ones.
import { describe, expect, it } from 'vitest'
import type { ReviewItem, SessionReview } from './api'
import { splitMissed, splitReview } from './review'

const item = (text: string, over: Partial<ReviewItem> = {}): ReviewItem => ({ text, utterance_ids: [], sources: [], ...over })
const review = (r: Partial<SessionReview['review']>, transcript: SessionReview['transcript'] = []): SessionReview => ({
  session_id: 's',
  transcript,
  gaps: [],
  review: { strengths: [], pacing: [], answered_questions: [], open_questions: [], missed_points: [], ...r },
})
const slide = (n: number) => ({ source_id: 'deck', revision: 1, ref: `slide ${n}` })

describe('splitReview by kind', () => {
  const rv = review({
    pacing: [
      { section_id: 'a', title: 'Problem', planned_s: 30, actual_s: 20, status: 'spoken', ref: 'slide 2', source_id: 'deck' },
      { section_id: 'b', title: 'Pricing', planned_s: 30, actual_s: 0, status: 'skipped', ref: 'slide 3', source_id: 'deck' },
      { section_id: 'c', title: 'Ask', planned_s: 20, actual_s: 0, status: 'not_reached', ref: 'slide 4', source_id: 'deck' },
    ],
    missed_points: [
      item('You said “$30/year”. Slide 3 says $30/month.', { kind: 'wrong', said: '$30/year', says: '$30/month', at_ms: 11_000, sources: [slide(3)] }),
      item('You left out 48 hours (First customer).', { kind: 'figure_missing', label: 'First customer', says: '48 hours', sources: [slide(2)] }),
      item('Errands: Students lose 3 hours a week.', { kind: 'skipped', section_id: 'a', section_title: 'Problem', label: 'Errands', summary: 'Students lose 3 hours a week.', touched: true }),
      item('Price: $2 a delivery.', { kind: 'skipped', section_id: 'b', section_title: 'Pricing', label: 'Price', summary: '$2 a delivery.' }),
      item('No car: Most first-years have no car.', { kind: 'skipped', section_id: 'a', section_title: 'Problem', label: 'No car', summary: 'Most first-years have no car.' }),
    ],
    strengths: [
      item('Covered “Core promise” 4 s after the glasses showed it.', { kind: 'covered', at_ms: 17_000 }),
      item('Back to your talk 2 s after answering “Is anyone paying?”.', { kind: 'back_on_track', question_id: 'q1' }),
    ],
    answered_questions: [item('“Is anyone paying?” Asked 0:09, answered 0:11.', { kind: 'answered', question_id: 'q1', asked_ms: 9000, answered_ms: 11_000, at_ms: 9000 })],
    open_questions: [item('“What about rent?” You said you’d come back to this, but didn’t.', { kind: 'open', at_ms: 30_000 })],
    teammate_missed: [item('The ask: $500K.', { kind: 'skipped', presenter: 'Adhvik', label: 'The ask', summary: '$500K.' })],
  })
  const s = splitReview(rv)

  it('puts each kind in its own list', () => {
    expect(s.wrong.map(i => i.said)).toEqual(['$30/year'])
    expect(s.figures.map(i => i.says)).toEqual(['48 hours'])
    expect(s.teammates.map(i => i.presenter)).toEqual(['Adhvik'])
    expect(s.unreached.map(p => p.section_id)).toEqual(['c'])
  })
  it('lists touched points last', () => {
    expect(s.skipped.map(i => i.label)).toEqual(['Price', 'No car', 'Errands'])
  })
  it('hangs back-on-track under its question, open questions first', () => {
    expect(s.good.map(i => i.kind)).toEqual(['covered'])
    expect(s.questions).toMatchObject([
      { question: 'What about rent?', open: true, note: 'You said you’d come back to this, but didn’t.', asked_ms: 30_000 },
      { question: 'Is anyone paying?', open: false, asked_ms: 9000, answered_ms: 11_000, back: '✓ Back to your talk 2 s later.' },
    ])
  })
})

describe('splitReview on an old review (no kind, no status)', () => {
  const rv = review(
    {
      pacing: [
        { section_id: 'p1', title: 'Problem.', planned_s: 30, actual_s: 12 },
        { section_id: 'p2', title: 'Solution', planned_s: 30, actual_s: 0 },
        { section_id: 'p3', title: 'Traction', planned_s: 30, actual_s: 9 },
        { section_id: 'p4', title: 'Ask', planned_s: 30, actual_s: 0 },
      ],
      missed_points: [
        item('You said "about a thousand" at 01:46; slide 4 says 1,200 orders a week.', { at_ms: 106_000, sources: [slide(4)] }),
        item('You said “$20” at 01:10; slide 6 says CAC of $14.'),
        item('Orders · $18 average basket wasn’t said', { sources: [slide(4)] }),
        item('Problem. · Errands', { sources: [slide(2)] }),
        item('Problem. · Event website', { sources: [slide(2)] }),
        item('Solution · Dark store', { sources: [slide(3)] }),
        item('Ask · Pre-seed', { sources: [slide(7)] }),
        item('A point with no section'),
      ],
      strengths: [item('Picked up “Problem. · errands” right after the cue.', { at_ms: 3000 }), item('Back to your talk 4 s after answering “How many customers?”', { at_ms: 50_000 })],
      answered_questions: [item('“How many customers?” · answered at 00:41', { at_ms: 38_000 })],
      open_questions: [item('“What does it cost?” · deferred and not answered later', { at_ms: 60_000 })],
    },
    [{ utterance_id: 'u1', start_ms: 0, end_ms: 1000, speaker: 'uncertain', text: 'Hi' }],
  )
  const s = splitReview(rv)

  it('works out each section’s status from its time', () => {
    expect(s.sections.map(p => p.status)).toEqual(['spoken', 'skipped', 'spoken', 'not_reached'])
    expect(s.sections[0]).toMatchObject({ ref: 'slide 2', source_id: 'deck' })
  })
  it('accepts both quote styles for a wrong figure, and reads the old fields back', () => {
    expect(s.wrong.map(i => i.said)).toEqual(['about a thousand', '$20'])
    expect(s.wrong[0].says).toBe('1,200 orders a week')
    expect(s.figures).toMatchObject([{ kind: 'figure_missing', label: 'Orders', says: '$18 average basket' }])
  })
  it('groups old points by section, drops furniture and points in sections never reached', () => {
    expect(s.skipped.map(i => [i.section_id, i.label ?? i.text])).toEqual([
      ['p1', 'Errands'],
      ['p2', 'Dark store'],
      [undefined, 'A point with no section'],
    ])
  })
  it('rewords the old strengths and questions', () => {
    expect(s.good.map(i => i.text)).toEqual(['Covered “Errands” right after the glasses showed it.'])
    expect(s.questions).toMatchObject([
      { question: 'What does it cost?', open: true, note: 'You said you’d come back to this, but didn’t.' },
      { question: 'How many customers?', open: false, asked_ms: 38_000, answered_ms: 41_000, back: '✓ Back to your talk 4 s later.' },
    ])
  })
})

describe('old review: a section’s slide from a strength', () => {
  it('a section with no old points takes its slide from a “Picked up” strength', () => {
    const rv = review({
      pacing: [{ section_id: 't', title: 'Traction', actual_s: 50 }],
      strengths: [item('Picked up “Traction · sign-ups” 3 s after the cue.', { sources: [slide(4)] })],
    })
    expect(splitReview(rv).sections[0]).toMatchObject({ status: 'spoken', ref: 'slide 4', source_id: 'deck' })
  })
})

describe('splitMissed (kept for old callers)', () => {
  it('uses kind, else the wording, with either quote style', () => {
    const r = splitMissed([item('Traction · Weekly orders'), item('You said "1,500 orders" at 00:42; slide 5 says 1,200.'), item('You said “$20” at 01:10; slide 6 says $14.'), item('x', { kind: 'wrong' }), item('You said “y”', { kind: 'skipped' })])
    expect(r.wrongNumbers.map(i => i.text)).toEqual(['You said "1,500 orders" at 00:42; slide 5 says 1,200.', 'You said “$20” at 01:10; slide 6 says $14.', 'x'])
    expect(r.missed.map(i => i.text)).toEqual(['Traction · Weekly orders', 'You said “y”'])
    expect(splitMissed([])).toEqual({ wrongNumbers: [], missed: [] })
  })
})
