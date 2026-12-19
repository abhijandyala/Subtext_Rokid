// What the review page shows for two stored reviews in the old shape (fixtures/old-reviews.ts): one where
// nothing was heard, one that stopped on slide 1. Old reviews are never rebuilt, so they must read well as stored.
import { describe, expect, it } from 'vitest'
import type { PrepView, SessionReview } from './api'
import { oldNothingHeard, oldStoppedEarly } from './fixtures/old-reviews'
import { sectionHeading, unreachedRange } from './format'
import { coverage, hasSpeakers, nothingHeardLine, sectionsOf, splitReview, stoppedEarlyLine, timePill, transcriptText } from './review'

type PrepSections = NonNullable<PrepView['prep']>['sections']
const planned = (rv: SessionReview) => rv.review.pacing.reduce((n, p) => n + (p.planned_s ?? 0), 0)
/** Every string a review would show from these helpers, to search for words that mustn't appear. */
const shown = (rv: SessionReview, totalMs: number) => {
  const s = splitReview(rv)
  return JSON.stringify([s, stoppedEarlyLine(s.sections, totalMs, planned(rv)), transcriptText(rv)])
}

describe('old review: nothing heard (12 s)', () => {
  const rv = oldNothingHeard()
  it('is the Nothing heard state: no transcript, so no tiles or folds', () => {
    expect(rv.transcript).toHaveLength(0)
    expect(nothingHeardLine(rv, 11_900)).toBe('The mic didn’t pick up any speech in these 0:11. Check the mic, then try again.')
    expect(transcriptText(rv, 'Bridge · Dec 18 · 0:11')).toBe('')
  })
  it('with gaps, says when the audio was lost and why', () => {
    const gaps = [
      { from_ms: 2000, to_ms: 3000, reason: 'mic_stalled' },
      { from_ms: 4000, to_ms: 11_000, reason: 'network' },
    ]
    expect(nothingHeardLine({ ...rv, gaps }, 11_900)).toBe('Audio was lost from 0:02 to 0:11 (Connection dropped), so there’s nothing to review.')
  })
  it('every section is not reached, so no point is listed as skipped', () => {
    const s = splitReview(rv)
    expect(s.unreached).toHaveLength(14)
    expect(s.skipped).toEqual([])
  })
})

describe('old review: stopped on slide 1 (39 s of a 5:00 plan)', () => {
  const rv = oldStoppedEarly()
  const totalMs = 38_846
  const s = splitReview(rv)

  it('slide 1 was spoken; the other 13 sections were not reached', () => {
    expect(s.sections[0]).toMatchObject({ status: 'spoken', ref: 'slide 1' })
    expect(s.unreached).toHaveLength(13)
    expect(s.sections.filter(p => p.status === 'skipped')).toEqual([])
    expect(unreachedRange(s.unreached)).toBe('Slides 2–15')
  })
  it('says where it stopped', () => {
    expect(planned(rv)).toBe(300)
    expect(stoppedEarlyLine(s.sections, totalMs, 300)).toBe('You stopped at 0:38 of 5:00, on slide 1. 13 sections weren’t reached.')
  })
  it('the Time pill says “of 5:00”, not “in time”', () => {
    expect(timePill(totalMs, 300, s.unreached.length > 0)).toEqual({ text: 'of 5:00', tone: 'neutral' })
  })
  it('the hackathon and website on slide 1 aren’t skipped points; later slides’ points aren’t either', () => {
    expect(s.skipped).toEqual([])
  })
  it('a slide title typed with a straight apostrophe reads with a curly one', () => {
    expect(s.unreached.map(sectionHeading)).toContain('Slide 13 · What’s next')
    const old = { ...rv, review: { ...rv.review, strengths: [{ text: 'Picked up “What\'s next · roadmap\'s goal” right after the cue.', utterance_ids: [], sources: [] }] } }
    expect(splitReview(old).good.map(i => i.text)).toEqual(['Covered “Roadmap’s goal” right after the glasses showed it.'])
  })
  it('rewords the strength', () => {
    expect(s.good.map(i => i.text)).toEqual(['Covered “Core promise” 4 s after the glasses showed it.'])
  })
  it('shows no speaker labels, and never “Not sure who”', () => {
    expect(hasSpeakers(rv)).toBe(false)
    expect(transcriptText(rv).split('\n')[0]).toBe('0:05 So now')
    expect(shown(rv, totalMs)).not.toContain('Not sure who')
  })
  it('a point on slide 1 that isn’t furniture is grouped under the slide', () => {
    const extra = { ...rv, review: { ...rv.review, missed_points: [...rv.review.missed_points, { text: 'Cut the line before it forms. · Waiting cost', utterance_ids: [], sources: [{ source_id: 'src-fixture', revision: 1, ref: 'slide 1' }] }] } }
    expect(splitReview(extra).skipped).toMatchObject([{ section_id: 'sec-src-fixture-slide-1', section_title: 'Cut the line before it forms.', label: 'Waiting cost' }])
  })
  it('Covered counts slide 1’s points against the prep, furniture left out', () => {
    const prep: PrepSections = [
      { section_id: 'sec-src-fixture-slide-1', title: 'Cut the line', points: ['Core promise · x', 'Hackathon entry · y', 'Website · z'].map((summary, i) => ({ point_id: `p${i}`, summary, details: [], sources: [] })) },
      { section_id: 'sec-src-fixture-slide-2', title: 'Two', points: [{ point_id: 'p9', summary: 'Morning pattern · x', details: [], sources: [] }] },
    ]
    expect(coverage(s, prep, null)).toEqual({ said: 1, total: 1 })
    expect(coverage(s, null, null)).toBeNull()
    // Prep that no longer matches the review: nothing to count against.
    expect(coverage(s, [{ ...prep[0], section_id: 'other' }], null)).toBeNull()
  })
})

describe('time pill', () => {
  it('over the limit', () => expect(timePill(312_000, 300, false)).toEqual({ text: '0:12 over', tone: 'warn' }))
  it('every section reached and under the limit', () => expect(timePill(290_000, 300, false)).toEqual({ text: 'in time', tone: 'ok' }))
  it('no limit', () => expect(timePill(290_000, null, true)).toEqual({ text: 'no limit', tone: 'neutral' }))
})

describe('stopped-early line', () => {
  const rv: SessionReview = {
    session_id: 's',
    transcript: [],
    gaps: [],
    review: {
      strengths: [],
      pacing: [
        { section_id: 'a', title: 'Problem.', actual_s: 20, status: 'spoken' },
        { section_id: 'b', title: 'Ask', actual_s: 0, status: 'not_reached' },
      ],
      answered_questions: [],
      open_questions: [],
      missed_points: [],
    },
  }
  it('names the section when it isn’t a slide; no limit, no “of”', () => {
    expect(stoppedEarlyLine(sectionsOf(rv), 21_000, null)).toBe('You stopped at 0:21, on “Problem”. 1 section wasn’t reached.')
  })
  it('speech heard but no section reached: says it stopped before the first one', () => {
    const none = { ...rv, review: { ...rv.review, pacing: rv.review.pacing.map(p => ({ ...p, actual_s: 0, status: 'not_reached' as const })) } }
    expect(stoppedEarlyLine(sectionsOf(none), 9_000, 60)).toBe('You stopped at 0:09 of 1:00, before the first section. 2 sections weren’t reached.')
  })
  it('nothing when every section was reached', () => {
    expect(stoppedEarlyLine(sectionsOf({ ...rv, review: { ...rv.review, pacing: [rv.review.pacing[0]] } }), 21_000, 60)).toBeNull()
  })
})
