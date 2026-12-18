import { describe, expect, it } from 'vitest'
import { motionOn, transitionFor } from './motion'

describe('transitionFor', () => {
  it('the first screen comes in', () => {
    expect(transitionFor(null, '#/')).toEqual({ kind: 'forward' })
  })
  it('the same screen (another query, polling) does not move', () => {
    expect(transitionFor('#/', '#/?flash=Saved')).toEqual({ kind: 'none' })
    expect(transitionFor('#/talk/a/start', '#/talk/a/start')).toEqual({ kind: 'none' })
    expect(transitionFor('#/talk/a', '#/talk/a/material')).toEqual({ kind: 'none' })
  })
  it('steps of one pitch slide sideways, in the stepper order', () => {
    expect(transitionFor('#/talk/a/material', '#/talk/a/outline')).toEqual({ kind: 'step', dir: 1 })
    expect(transitionFor('#/talk/a/start', '#/talk/a/material')).toEqual({ kind: 'step', dir: -1 })
    expect(transitionFor('#/talk/a', '#/talk/a/start')).toEqual({ kind: 'step', dir: 1 })
  })
  it('another pitch, or a step to a side screen, is a forward move', () => {
    expect(transitionFor('#/talk/a/start', '#/talk/b/start')).toEqual({ kind: 'forward' })
    expect(transitionFor('#/talk/a/start', '#/talk/a/team')).toEqual({ kind: 'forward' })
    expect(transitionFor('#/', '#/talk/a/start')).toEqual({ kind: 'forward' })
  })
  it('home, a parent, or the screen before is back', () => {
    expect(transitionFor('#/talk/a/start', '#/')).toEqual({ kind: 'back' })
    expect(transitionFor('#/talk/a/source/s1', '#/talk/a/material')).toEqual({ kind: 'back' })
    expect(transitionFor('#/talk/a/team', '#/talk/a/start', '#/talk/a/start')).toEqual({ kind: 'back' })
    expect(transitionFor('#/setup', '#/')).toEqual({ kind: 'forward' })
  })
})

describe('motionOn', () => {
  it('is off without element.animate (tests, old WebViews)', () => {
    expect(motionOn()).toBe(false)
  })
})
