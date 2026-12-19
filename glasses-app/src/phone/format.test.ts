import { describe, expect, it } from 'vitest'
import { curly, duration, gapReason, gapText, moment, refLabel, sectionHeading, sentenceCase, titleText, unreachedRange } from './format'
import { sentenceCase as fromPrep } from './prep-screens'

describe('review formats', () => {
  it('titleText: sentence case, one line, no trailing period or colon', () => {
    expect(titleText('TWO ROUTINE CHANGES.')).toBe('Two routine changes')
    expect(titleText('Test a change against everything it touches.')).toBe('Test a change against everything it touches')
    expect(titleText('Problem:')).toBe('Problem')
    expect(titleText('AI alone guesses. Domino tests.')).toBe('AI alone guesses. Domino tests')
    expect(titleText('Two\nlines')).toBe('Two lines')
    expect(titleText('Q&A')).toBe('Q&A')
    expect(titleText('FAQ')).toBe('FAQ')
    expect(titleText('TEAM')).toBe('Team')
    expect(titleText('ASK.')).toBe('Ask')
    expect(titleText('FAQ:')).toBe('FAQ')
  })

  it('titleText and curly: straight quotes typed on a slide come out curly', () => {
    expect(titleText("What's next")).toBe('What’s next')
    expect(titleText('The "one wait" promise.')).toBe('The “one wait” promise')
    // Only apostrophes inside a word change: a single-quoted phrase is left as typed.
    expect(curly("Don't 'quote' me")).toBe("Don’t 'quote' me")
    expect(curly('No quotes here')).toBe('No quotes here')
  })

  it('sentenceCase moved here and is still what prep-screens exports', () => {
    expect(fromPrep).toBe(sentenceCase)
  })

  it('refLabel: what people call each place', () => {
    expect(refLabel({ ref: 'slide 3' })).toBe('Slide 3')
    expect(refLabel({ ref: 'para 2' })).toBe('Paragraph 2')
    expect(refLabel({ ref: 'paragraph 7' })).toBe('Paragraph 7')
    expect(refLabel({ ref: 'page 4' })).toBe('Page 4')
    expect(refLabel({ ref: 'speaker notes 5' })).toBe('Your notes for slide 5')
    expect(refLabel({ source_id: 'correction', ref: 'cr-1' })).toBe('Your correction')
    expect(refLabel({ ref: 'appendix' })).toBe('Appendix')
  })

  it('moment rounds down; duration is seconds under a minute, else m:ss', () => {
    expect(moment(13_800)).toBe('0:13')
    expect(moment(65_999)).toBe('1:05')
    expect(moment(-5)).toBe('0:00')
    expect(duration(38_000)).toBe('38 s')
    expect(duration(65_000)).toBe('1:05')
    expect(duration(285_000)).toBe('4:45')
  })

  it('gapText: every reason code in plain words', () => {
    const cases: Record<string, string> = {
      mic_stalled: 'Mic stopped',
      mic_lost: 'Mic stopped',
      mic_broken: 'Mic stopped',
      network: 'Connection dropped',
      socket_closed: 'Connection dropped',
      frame_jump: 'Audio skipped',
      queue_overflow: 'Audio skipped',
      app_backgrounded: 'Phone app was in the background',
      app_restarted: 'App restarted',
      mic_disconnected: 'Audio lost',
      something_new: 'Audio lost',
    }
    for (const [code, words] of Object.entries(cases)) {
      expect(gapReason(code)).toBe(words)
      expect(gapText({ from_ms: 41_000, to_ms: 47_000, reason: code })).toBe(`No audio for 6 s · ${words}.`)
    }
    expect(gapText({ from_ms: 39_000, to_ms: 39_000, reason: 'socket_closed' })).toBe('Audio stopped here · Connection dropped.')
  })

  it('sectionHeading: "Slide N · Title" for a deck, else the title', () => {
    expect(sectionHeading({ ref: 'slide 1', title: 'Test a change against everything it touches.' })).toBe('Slide 1 · Test a change against everything it touches')
    expect(sectionHeading({ ref: 'para 3', title: 'PROBLEM' })).toBe('Problem')
    expect(sectionHeading({ title: 'Ask' })).toBe('Ask')
  })

  it('unreachedRange: a span of slides in order, else a count', () => {
    const s = (n: number, source_id = 'deck') => ({ ref: `slide ${n}`, source_id })
    expect(unreachedRange([2, 3, 4, 5].map(n => s(n)))).toBe('Slides 2–5')
    expect(unreachedRange([s(4)])).toBe('Slide 4')
    // Slide 14 has no section of its own; it wasn't reached either, so the span still holds.
    expect(unreachedRange([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 15].map(n => s(n)))).toBe('Slides 2–15')
    // Out of order, from two files, or not slides: a count.
    expect(unreachedRange([s(5), s(3)])).toBe('2 sections')
    expect(unreachedRange([s(2), s(3, 'other')])).toBe('2 sections')
    expect(unreachedRange([{ ref: 'para 2' }, { ref: 'para 3' }, {}])).toBe('3 sections')
    expect(unreachedRange([{}])).toBe('1 section')
  })
})
