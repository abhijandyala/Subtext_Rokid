import { describe, expect, it } from 'vitest'
import { scriptBack, scriptBackLabel, scriptHref } from './script-entry'

describe('script entry and back', () => {
  it('carries the screen it was opened from', () => {
    expect(scriptHref('talk-1', '#/talk/talk-1/settings?from=start')).toBe('#/talk/talk-1/script?back=%23%2Ftalk%2Ftalk-1%2Fsettings%3Ffrom%3Dstart')
  })
  it('goes back there, if it is a screen of this pitch', () => {
    expect(scriptBack('talk-1', '#/talk/talk-1/settings?from=start')).toBe('#/talk/talk-1/settings?from=start')
    expect(scriptBack('talk-1', '#/talk/talk-1/outline')).toBe('#/talk/talk-1/outline')
  })
  it('else to What it learned', () => {
    expect(scriptBack('talk-1', null)).toBe('#/talk/talk-1/outline')
    expect(scriptBack('talk-1', '#/talk/talk-2/settings')).toBe('#/talk/talk-1/outline')
    expect(scriptBack('talk-1', '#/talk/talk-10/settings')).toBe('#/talk/talk-1/outline')
    expect(scriptBack('talk-1', 'https://example.com')).toBe('#/talk/talk-1/outline')
    expect(scriptBack('talk-1', '#/talk/talk-1/script?back=x')).toBe('#/talk/talk-1/outline')
  })
  it('names the place it goes back to', () => {
    expect(scriptBackLabel('#/talk/t/settings?from=start')).toBe('Glasses settings')
    expect(scriptBackLabel('#/talk/t/outline')).toBe('What it learned')
  })
})
