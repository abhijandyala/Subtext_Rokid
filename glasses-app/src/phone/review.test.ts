import { describe, expect, it } from 'vitest'
import type { SessionReview } from './api'
import { transcriptText } from './review'

const review = (transcript: SessionReview['transcript'], gaps: SessionReview['gaps'] = []): SessionReview => ({
  session_id: 's',
  transcript,
  gaps,
  review: { strengths: [], pacing: [], answered_questions: [], open_questions: [], missed_points: [] },
})
const line = (id: string, start_ms: number, speaker: 'wearer' | 'other' | 'uncertain', text: string) => ({ utterance_id: id, start_ms, end_ms: start_ms + 2000, speaker, text })

describe('transcriptText (what Copy and Share send)', () => {
  it('puts lines and gaps in time order; a gap says why and is never filled', () => {
    const text = transcriptText(review([line('u2', 65_000, 'other', 'Does anyone pay?'), line('u1', 1_000, 'wearer', 'We signed our first customer in two days.')], [{ from_ms: 41_000, to_ms: 47_000, reason: 'mic_stalled' }]))
    expect(text).toBe(['0:01 You: We signed our first customer in two days.', '0:41 [no audio for 6 s · mic stopped]', '1:05 Someone else: Does anyone pay?'].join('\n'))
  })

  it('no speaker labels when every line is unclear', () => {
    expect(transcriptText(review([line('u1', 5_740, 'uncertain', 'So now'), line('u2', 9_760, 'uncertain', 'so this is it')]))).toBe('0:05 So now\n0:09 so this is it')
  })

  it('labels every line when some are known, unclear ones as Unclear', () => {
    expect(transcriptText(review([line('u1', 0, 'wearer', 'Hi'), line('u2', 3000, 'uncertain', 'Hm')]))).toBe('0:00 You: Hi\n0:03 Unclear: Hm')
  })

  it('starts with the header line, then a blank line', () => {
    expect(transcriptText(review([line('u1', 0, 'uncertain', 'Hi')]), 'Domino · Dec 18 · 0:38')).toBe('Domino · Dec 18 · 0:38\n\n0:00 Hi')
  })

  it('nothing to share: empty, even with a header', () => {
    expect(transcriptText(review([]), 'Pitch · Dec 18 · 0:11')).toBe('')
  })

  it('a gap under a second: audio stopped here', () => {
    expect(transcriptText(review([], [{ from_ms: 39_000, to_ms: 39_000, reason: 'socket_closed' }]))).toBe('0:39 [audio stopped here · connection dropped]')
  })
})
