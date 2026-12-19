// The corner timer (settings lens.timer, Dec 19): formatting, which text for which setting, the local
// tick from the last session_clock, and where the page draws it.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { clockElapsedMs, formatClock, mergeClock, msToNextTick, readClock, timerCorner, timerFace, timerNow } from './clock.ts'
import type { PitchClock } from './clock.ts'

test('formatClock: m:ss, minutes unpadded, seconds always two digits', () => {
  assert.equal(formatClock(0), '0:00')
  assert.equal(formatClock(7), '0:07')
  assert.equal(formatClock(59.9), '0:59')
  assert.equal(formatClock(60), '1:00')
  assert.equal(formatClock(192), '3:12')
  assert.equal(formatClock(108), '1:48')
  assert.equal(formatClock(725), '12:05')
  assert.equal(formatClock(4500), '75:00')
  assert.equal(formatClock(-5), '0:00')
  assert.equal(formatClock(NaN), '0:00')
})

test('left: counts down, "0:00" at the limit (already emphasised), then "+0:12" past it', () => {
  assert.deepEqual(timerFace('left', 300, 0, 'talk', 0), { text: '5:00', over: false })
  assert.deepEqual(timerFace('left', 300, 108_000, 'talk', 0), { text: '3:12', over: false })
  // A second shows until it is fully gone: 1.9 s in is still "4:59".
  assert.deepEqual(timerFace('left', 300, 1_900, 'talk', 0), { text: '4:59', over: false })
  assert.deepEqual(timerFace('left', 300, 299_999, 'talk', 0), { text: '0:01', over: false })
  assert.deepEqual(timerFace('left', 300, 300_000, 'talk', 0), { text: '0:00', over: true })
  assert.deepEqual(timerFace('left', 300, 312_400, 'talk', 0), { text: '+0:12', over: true })
  assert.deepEqual(timerFace('left', 300, 365_000, 'talk', 0), { text: '+1:05', over: true })
})

test('left without a time limit counts up, never over', () => {
  assert.deepEqual(timerFace('left', null, 108_000, 'talk', 0), { text: '1:48', over: false })
  assert.deepEqual(timerFace('left', 0, 108_000, 'talk', 0), { text: '1:48', over: false })
})

test('elapsed: time since Start, emphasised once past the limit', () => {
  assert.deepEqual(timerFace('elapsed', 300, 108_000, 'talk', 0), { text: '1:48', over: false })
  assert.deepEqual(timerFace('elapsed', 300, 312_000, 'talk', 0), { text: '5:12', over: true })
  assert.deepEqual(timerFace('elapsed', null, 725_000, 'talk', 0), { text: '12:05', over: false })
})

test('Q&A: "Q&A 0:45" since Q&A started, in both modes, never over', () => {
  assert.deepEqual(timerFace('left', 300, 345_000, 'qa', 300_000), { text: 'Q&A 0:45', over: false })
  assert.deepEqual(timerFace('elapsed', null, 245_000, 'qa', 200_000), { text: 'Q&A 0:45', over: false })
})

test('off: nothing, in the talk and in Q&A', () => {
  assert.equal(timerFace('off', 300, 10_000, 'talk', 0), null)
  assert.equal(timerFace('off', 300, 10_000, 'qa', 0), null)
})

test('readClock: keeps elapsed, limit, phase and the Q&A start; unusable messages give null', () => {
  assert.deepEqual(readClock({ elapsed_ms: 1000, time_limit_s: 300, phase: 'talk' }, 50), { elapsedMs: 1000, receivedAt: 50, limitS: 300, phase: 'talk', phaseStartedMs: 0 })
  assert.deepEqual(readClock({ elapsed_ms: 9000, time_limit_s: null, phase: 'qa', phase_started_ms: 8000 }, 50), { elapsedMs: 9000, receivedAt: 50, limitS: null, phase: 'qa', phaseStartedMs: 8000 })
  // Q&A without a start: counts from this message. A bad limit is no limit; an unknown phase is the talk.
  assert.equal(readClock({ elapsed_ms: 9000, phase: 'qa' }, 50)!.phaseStartedMs, 9000)
  assert.equal(readClock({ elapsed_ms: 9000, time_limit_s: -1, phase: 'talk' }, 50)!.limitS, null)
  assert.equal(readClock({ elapsed_ms: 9000, phase: 'later' }, 50)!.phase, 'talk')
  assert.equal(readClock({ phase: 'talk' }, 50), null)
  assert.equal(readClock({ elapsed_ms: 'soon', phase: 'talk' }, 50), null)
})

test('the lens ticks locally from the last clock message', () => {
  const c: PitchClock = { elapsedMs: 100_000, receivedAt: 5_000, limitS: 120, phase: 'talk', phaseStartedMs: 0 }
  assert.equal(clockElapsedMs(c, 5_000), 100_000)
  assert.equal(clockElapsedMs(c, 17_500), 112_500)
  // The page's clock running behind the message's arrival never goes backwards.
  assert.equal(clockElapsedMs(c, 4_000), 100_000)
  assert.deepEqual(timerNow('left', c, 5_000), { text: '0:20', over: false })
  assert.deepEqual(timerNow('left', c, 27_000), { text: '+0:02', over: true })
  assert.equal(timerNow('left', null, 27_000), null)
})

test('the next tick lands just after the shown second changes, never in a busy loop', () => {
  const c: PitchClock = { elapsedMs: 100_300, receivedAt: 0, limitS: 120, phase: 'talk', phaseStartedMs: 0 }
  assert.equal(msToNextTick(c, 0), 710)
  assert.equal(msToNextTick(c, 690), 50)
  const qa: PitchClock = { elapsedMs: 100_000, receivedAt: 0, limitS: 120, phase: 'qa', phaseStartedMs: 99_600 }
  assert.equal(msToNextTick(qa, 0), 610)
})

test('the timer sits in the corner away from the cue block', () => {
  assert.equal(timerCorner('bottom'), 'top')
  assert.equal(timerCorner('middle'), 'top')
  assert.equal(timerCorner('top'), 'bottom')
})

test('the page draws the timer in its own rows of the frame, outside the cue block', () => {
  const page = readFileSync(fileURLToPath(new URL('../pages/cue/index.ink', import.meta.url)), 'utf8')
  const markup = page.slice(page.indexOf('<page>'), page.indexOf('</page>'))
  const top = markup.indexOf('ink:if="{{ timerTop }}"')
  const blockOpen = markup.indexOf('<view class="{{ lensCls }}">')
  const rows = markup.indexOf('ink:for="{{ rows }}"')
  const bottom = markup.indexOf('ink:if="{{ timerBottom }}"')
  assert.ok(top > 0 && blockOpen > top && rows > blockOpen && bottom > rows, 'timer row, cue block, timer row')
  // The block is closed before the bottom timer: the timer is the frame's child, never a cue row.
  assert.ok(markup.lastIndexOf('</view>', bottom) > markup.indexOf('{{ debugText }}'))
  // Nothing in the page positions the timer on top of the lines.
  assert.doesNotMatch(page, /position:\s*absolute/)
})

test('a resync under a second behind the lens keeps the lens time, so a countdown never steps back', () => {
  const prev: PitchClock = { elapsedMs: 100_000, receivedAt: 0, limitS: 300, phase: 'talk', phaseStartedMs: 0 }
  // 20.3 s later the lens shows 120.3 s ("3:00" left); the server's resync says 119.9 s ("3:01").
  const late = readClock({ elapsed_ms: 119_900, time_limit_s: 300, phase: 'talk' }, 20_300)!
  assert.deepEqual(timerNow('left', late, 20_300), { text: '3:01', over: false })
  const kept = mergeClock(prev, late)
  assert.equal(kept.elapsedMs, 120_300)
  assert.equal(kept.receivedAt, 20_300)
  assert.deepEqual(timerNow('left', kept, 20_300), { text: '3:00', over: false })
  // Ahead of the lens: follow the server.
  assert.equal(mergeClock(prev, readClock({ elapsed_ms: 121_000, time_limit_s: 300, phase: 'talk' }, 20_300)!).elapsedMs, 121_000)
  // A second or more behind (the audio stopped): follow the server.
  assert.equal(mergeClock(prev, readClock({ elapsed_ms: 110_000, time_limit_s: 300, phase: 'talk' }, 20_300)!).elapsedMs, 110_000)
  // A new phase or a new limit is never held back.
  assert.equal(mergeClock(prev, readClock({ elapsed_ms: 119_900, time_limit_s: 300, phase: 'qa', phase_started_ms: 119_000 }, 20_300)!).elapsedMs, 119_900)
  assert.equal(mergeClock(prev, readClock({ elapsed_ms: 119_900, time_limit_s: 240, phase: 'talk' }, 20_300)!).elapsedMs, 119_900)
  assert.equal(mergeClock(null, late), late)
})

test('a Q&A resync without its start keeps the Q&A start the lens had', () => {
  const qa = readClock({ elapsed_ms: 300_000, phase: 'qa', phase_started_ms: 290_000 }, 0)!
  const again = readClock({ elapsed_ms: 330_000, phase: 'qa' }, 30_000, qa)!
  assert.equal(again.phaseStartedMs, 290_000)
  assert.deepEqual(timerNow('left', again, 30_000), { text: 'Q&A 0:40', over: false })
  // From the talk, Q&A without a start counts from that message.
  const talk = readClock({ elapsed_ms: 100_000, phase: 'talk' }, 0)!
  assert.equal(readClock({ elapsed_ms: 330_000, phase: 'qa' }, 30_000, talk)!.phaseStartedMs, 330_000)
})
