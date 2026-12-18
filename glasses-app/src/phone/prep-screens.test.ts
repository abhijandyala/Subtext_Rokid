import { describe, expect, it } from 'vitest'
import { sentenceCase } from './prep-screens'

describe('sentenceCase', () => {
  it('calms a title written in capitals', () => {
    expect(sentenceCase('TWO ROUTINE CHANGES.')).toBe('Two routine changes.')
  })
  it('leaves a mixed-case title alone', () => {
    expect(sentenceCase('How Domino checks a change')).toBe('How Domino checks a change')
    expect(sentenceCase('AI alone guesses. Domino tests.')).toBe('AI alone guesses. Domino tests.')
  })
  it('leaves a title with no letters alone', () => {
    expect(sentenceCase('2026')).toBe('2026')
  })
})
