import { describe, expect, it } from 'vitest'
import { presetSettings } from '../contract/settings'
import type { SessionReview } from './api'
import { reviewMetrics } from './metrics'

const line = (start_s: number, end_s: number, text: string, speaker: 'wearer' | 'other' | 'uncertain' = 'wearer') => ({ utterance_id: `u${start_s}`, start_ms: start_s * 1000, end_ms: end_s * 1000, speaker, text })
const words = (n: number, w = 'word') => Array(n).fill(w).join(' ')
const review = (transcript: SessionReview['transcript'], pacing: SessionReview['review']['pacing'] = []): SessionReview => ({
  session_id: 's',
  transcript,
  gaps: [],
  review: { strengths: [], pacing, answered_questions: [], open_questions: [], missed_points: [] },
})

describe('review metrics', () => {
  const s = presetSettings('standard') // pace 100–165

  it('nothing of yours transcribed → no metrics', () => {
    expect(reviewMetrics(review([]), s)).toBeNull()
    expect(reviewMetrics(review([line(0, 5, 'Does anyone pay?', 'other')]), s)).toBeNull()
  })

  it('words a minute overall and per section, laid end to end from your first word', () => {
    // 60 s total: section A 0–30 s with 90 words (180 wpm), section B 30–60 s with 45 words (90 wpm).
    const r = review([line(0, 14, words(45)), line(15, 29, words(45)), line(31, 59, words(45)), line(40, 42, 'Is it live?', 'other')], [
      { section_id: 'a', title: 'Problem', actual_s: 30 },
      { section_id: 'x', title: 'Never reached', actual_s: 0 },
      { section_id: 'b', title: 'Ask', actual_s: 30 },
    ])
    const m = reviewMetrics(r, s)!
    expect(m.words).toBe(135)
    expect(m.wpm).toBe(Math.round(135 / (59 / 60)))
    expect(m.verdict).toBe('ok')
    expect(m.sections).toEqual([
      { title: 'Problem', seconds: 30, words: 90, wpm: 180, verdict: 'fast' },
      { title: 'Ask', seconds: 30, words: 45, wpm: 90, verdict: 'slow' },
    ])
    expect(m.target).toEqual({ min: 100, max: 165 })
  })

  it('a section under 10 s gets no pace', () => {
    const m = reviewMetrics(review([line(0, 20, words(40))], [{ section_id: 'a', title: 'Intro', actual_s: 5 }]), s)!
    expect(m.sections[0]).toMatchObject({ wpm: null, verdict: null })
  })

  it('fillers a minute: sounds apart from words, plus your own', () => {
    const mine = { ...s, review: { ...s.review, fillers: ['kind of', 'um'] } }
    const r = review([line(0, 30, 'Um so we, uh, basically built it. Umm, you know, I mean it is like kind of fast.'), line(30, 60, 'Hmm. Er, actually the like count is up.')])
    const m = reviewMetrics(r, mine)!
    expect(m.sounds.counts).toEqual(expect.arrayContaining([{ word: 'um', n: 2 }, { word: 'uh', n: 1 }, { word: 'hmm', n: 1 }, { word: 'er', n: 1 }]))
    expect(m.sounds.total).toBe(5)
    expect(m.sounds.perMin).toBe(5)
    const byWord = Object.fromEntries(m.fillerWords.counts.map(c => [c.word, c.n]))
    // "um" in your list is a sound already, so it isn't counted twice.
    expect(byWord).toEqual({ like: 2, so: 1, 'you know': 1, 'i mean': 1, basically: 1, actually: 1, 'kind of': 1 })
    expect(m.fillerWords.perMin).toBe(8)
    expect(m.fillerWords.counts[0]).toEqual({ word: 'like', n: 2 })
  })

  it('pace against the talk’s target', () => {
    const slow = reviewMetrics(review([line(0, 60, words(80))]), s)!
    expect(slow.verdict).toBe('slow')
    const custom = { ...s, review: { ...s.review, pace_min_wpm: 70 } }
    expect(reviewMetrics(review([line(0, 60, words(80))]), custom)!.verdict).toBe('ok')
  })
})
