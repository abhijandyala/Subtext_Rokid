import { describe, expect, it } from 'vitest'
import { draftRoute } from './drafts'

describe('draftRoute', () => {
  it('is the screen without its query', () => {
    expect(draftRoute('#/talk/t1/paste?flash=Saved')).toBe('talk/t1/paste')
    expect(draftRoute('#/talk/t1/source/s1?read=8%20slides')).toBe('talk/t1/source/s1')
  })
  it('names the home screen', () => {
    expect(draftRoute('')).toBe('home')
    expect(draftRoute('#/')).toBe('home')
  })
})
