import { describe, expect, it } from 'vitest'
import { scriptLine, SCRIPT_LINE_MAX } from '../src/live/line'

describe('scriptLine', () => {
  it('keeps a short sentence as it is', () => {
    expect(scriptLine('We now have 30 paying customers this month.')).toBe('We now have 30 paying customers this month.')
  })
  it('takes the first sentence of a longer excerpt', () => {
    expect(scriptLine('We help speakers keep their place. Most speakers rehearse with slides.')).toBe('We help speakers keep their place.')
  })
  it('cuts a long sentence at a word, not on a small word, and marks the cut', () => {
    const line = scriptLine('Most speakers rehearse with slides, then a judge asks about pricing on slide two.')
    expect(line.length).toBeLessThanOrEqual(SCRIPT_LINE_MAX)
    expect(line.endsWith('…')).toBe(true)
    expect(line).toBe('Most speakers rehearse with slides…')
    expect(scriptLine('Our glasses listen during the talk and offer a few words when the room falls quiet.')).toBe('Our glasses listen during the talk and offer…')
  })
  it('tidies spaces and line breaks', () => {
    expect(scriptLine('  We are asking\nfor two   introductions. ')).toBe('We are asking for two introductions.')
  })
})
