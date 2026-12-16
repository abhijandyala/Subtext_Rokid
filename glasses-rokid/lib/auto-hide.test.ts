// Auto-hide (lens.auto_hide_s): a cue leaves the lens after a while; a new cue shows again.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AutoHide } from './auto-hide.ts'
import type { Clock } from './live.ts'

function setup() {
  let t = 0
  const timers: Array<{ at: number; fn: () => void; id: number }> = []
  let ids = 0
  const clock: Clock = {
    now: () => t,
    setTimeout: (fn, ms) => {
      const id = ++ids
      timers.push({ at: t + ms, fn, id })
      return id
    },
    clearTimeout: id => {
      const i = timers.findIndex(x => x.id === id)
      if (i >= 0) timers.splice(i, 1)
    },
  }
  const advance = (ms: number) => {
    t += ms
    for (const due of timers.filter(x => x.at <= t).sort((a, b) => a.at - b.at)) {
      timers.splice(timers.indexOf(due), 1)
      due.fn()
    }
  }
  let hides = 0
  const auto = new AutoHide(clock, () => hides++)
  return { auto, advance, hides: () => hides, timers }
}

test('a cue is hidden auto_hide_s after it shows', () => {
  const { auto, advance, hides } = setup()
  auto.track('c1', 8000)
  advance(7999)
  assert.equal(auto.hidden, false)
  advance(1)
  assert.equal(auto.hidden, true)
  assert.equal(hides(), 1)
})

test('redraws with the same cue (a cue_update) keep the timer; a new cue shows and restarts it', () => {
  const { auto, advance, hides } = setup()
  auto.track('c1', 8000)
  advance(5000)
  auto.track('c1', 8000)
  advance(3000)
  assert.equal(auto.hidden, true)
  auto.track('c2', 8000)
  assert.equal(auto.hidden, false) // the new cue is on the lens
  advance(8000)
  assert.equal(auto.hidden, true)
  assert.equal(hides(), 2)
})

test('a cue cleared before the timer: nothing happens', () => {
  const { auto, advance, hides, timers } = setup()
  auto.track('c1', 8000)
  auto.track(null, 8000)
  assert.equal(timers.length, 0)
  advance(10_000)
  assert.equal(hides(), 0)
})

test('auto_hide_s 0 never hides', () => {
  const { auto, advance, hides } = setup()
  auto.track('c1', 0)
  advance(600_000)
  assert.equal(hides(), 0)
  assert.equal(auto.hidden, false)
})

test("the phone's Show brings the timed-out cue back until the next cue", () => {
  const { auto, advance } = setup()
  assert.equal(auto.reveal(), false)
  auto.track('c1', 5000)
  advance(5000)
  assert.equal(auto.reveal(), true)
  assert.equal(auto.hidden, false)
  advance(60_000)
  assert.equal(auto.hidden, false)
  auto.reset()
  assert.equal(auto.cueId, null)
})
