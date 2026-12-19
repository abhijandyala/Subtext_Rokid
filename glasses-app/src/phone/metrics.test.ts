import { describe, expect, it } from 'vitest'
import { presetSettings } from '../contract/settings'
import type { PacingEntry, SessionReview } from './api'
import { reviewMetrics, wordsIn } from './metrics'

const line = (start_s: number, end_s: number, text: string, speaker: 'wearer' | 'other' | 'uncertain' = 'wearer') => ({ utterance_id: `u${start_s}`, start_ms: start_s * 1000, end_ms: end_s * 1000, speaker, text })
const words = (n: number, w = 'word') => Array(n).fill(w).join(' ')
const review = (transcript: SessionReview['transcript'], pacing: PacingEntry[] = []): SessionReview => ({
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

  it('words a minute over speaking time, and per section over its own window', () => {
    // A warm-up before section A, then A 10–40 s (90 words in 30 s: 180 wpm), a pause, B 60–90 s (45 words: 90 wpm).
    const r = review([line(2, 4, 'So now'), line(10, 24, words(45)), line(25, 39, words(45)), line(60, 89, words(45)), line(70, 72, 'Is it live?', 'other')], [
      { section_id: 'a', title: 'Problem', actual_s: 30, status: 'spoken', start_ms: 10_000, end_ms: 40_000 },
      { section_id: 'x', title: 'Never reached', actual_s: 0, status: 'skipped' },
      { section_id: 'b', title: 'Ask', actual_s: 30, status: 'spoken', start_ms: 60_000, end_ms: 90_000 },
      { section_id: 'y', title: 'Later', actual_s: 0, status: 'not_reached' },
    ])
    const m = reviewMetrics(r, s)!
    expect(m.words).toBe(137)
    // Speaking time is the lines' own length (2 + 14 + 14 + 29 s), not the span with its pauses.
    expect(m.wpm).toBe(Math.round(137 / (59 / 60)))
    expect(m.verdict).toBe('ok')
    expect(m.sections).toEqual([
      { section_id: 'a', title: 'Problem', seconds: 30, words: 90, wpm: 180, verdict: 'fast' },
      { section_id: 'b', title: 'Ask', seconds: 30, words: 45, wpm: 90, verdict: 'slow' },
    ])
    expect(m.target).toEqual({ min: 100, max: 165 })
  })

  it('old reviews have no section windows: no per-section pace', () => {
    const m = reviewMetrics(review([line(0, 60, words(150))], [{ section_id: 'a', title: 'Intro', actual_s: 60 }]), s)!
    expect(m.sections).toEqual([])
    expect(m.wpm).toBe(150)
  })

  it('a section under 10 s gets no pace', () => {
    const m = reviewMetrics(review([line(0, 20, words(40))], [{ section_id: 'a', title: 'Intro', actual_s: 5, status: 'spoken', start_ms: 0, end_ms: 5000 }]), s)!
    expect(m.sections[0]).toMatchObject({ wpm: null, verdict: null })
  })

  it('under 10 s of speech: no pace and no rate a minute', () => {
    const m = reviewMetrics(review([line(5, 7, 'Um so now'), line(9, 11, 'so this is it, um')]), s)!
    expect(m.wpm).toBeNull()
    expect(m.sounds.perMin).toBeNull()
    expect(m.fillerWords.perMin).toBeNull()
    expect(m.sounds.total).toBe(2)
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

  it('“so” opening a sentence isn’t a filler; in the middle it is', () => {
    const count = (text: string) => reviewMetrics(review([line(0, 30, text)]), s)!.fillerWords.counts.find(c => c.word === 'so')?.n ?? 0
    expect(count('So now. so this is')).toBe(0)
    expect(count('it was, so, fine')).toBe(1)
  })

  it('counts words in any script, and gives no pace for Chinese or Japanese', () => {
    expect(wordsIn('café naïve')).toEqual(['café', 'naïve'])
    expect(wordsIn('We don’t stop')).toEqual(['we', 'don’t', 'stop'])
    const m = reviewMetrics(review([line(0, 30, '我们今天介绍一个新的产品，它可以帮助学生节省时间。')]), s)!
    expect(m.wpm).toBeNull()
  })

  it('pace against the talk’s target', () => {
    const slow = reviewMetrics(review([line(0, 60, words(80))]), s)!
    expect(slow.verdict).toBe('slow')
    const custom = { ...s, review: { ...s.review, pace_min_wpm: 70 } }
    expect(reviewMetrics(review([line(0, 60, words(80))]), custom)!.verdict).toBe('ok')
  })
})
