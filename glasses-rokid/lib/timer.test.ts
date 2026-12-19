// The corner timer and over-time reminders on the Rokid lens (Dec 19): session_clock from the server
// (lib/live.ts), the timer the page draws from it (lib/clock.ts, lib/lens-settings.ts timerRow), and
// the over-time TIME statuses, which show even when the status line is for problems only.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { LiveSession } from './live.ts'
import type { Clock, LensAction, LiveOptions, SocketHandlers } from './live.ts'
import { DEFAULT_SETTINGS } from './g2/settings.ts'
import type { SubtextSettings } from './g2/settings.ts'
import { NO_TIMER, TEXT_SIZES, lensLook, shapeView, timerRow } from './lens-settings.ts'
import { lensLines, pageRows } from './lines.ts'
import { AGENT_VERSION } from './config.ts'

class FakeSocket {
  sent: Array<string | ArrayBuffer> = []
  closed = false
  url: string
  on: SocketHandlers
  constructor(url: string, on: SocketHandlers) {
    this.url = url
    this.on = on
  }
  send(d: string | ArrayBuffer) {
    this.sent.push(d)
  }
  close() {
    this.closed = true
    this.on.onClose(1000, '')
  }
  json() {
    return this.sent.filter((d): d is string => typeof d === 'string').map(d => JSON.parse(d))
  }
  types() {
    return this.json().map(m => m.type)
  }
  frames() {
    return this.sent.filter(d => typeof d !== 'string').length
  }
  push(m: Record<string, unknown>) {
    this.on.onMessage(JSON.stringify({ v: 0, msg_id: `srv-${Math.random()}`, ...m }))
  }
}

function setup(over: Partial<LiveOptions> = {}) {
  let t = 1_000_000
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
    const end = t + ms
    for (;;) {
      const due = timers.filter(x => x.at <= end).sort((a, b) => a.at - b.at)[0]
      if (!due) break
      timers.splice(timers.indexOf(due), 1)
      t = Math.max(t, due.at)
      due.fn()
    }
    t = end
  }
  const sockets: FakeSocket[] = []
  const calls = { start: [] as Array<SubtextSettings | null>, lens: [] as LensAction[], done: 0 }
  const live = new LiveSession({
    server: 'wss://speech.example',
    token: 'tok-123',
    talkId: '',
    standby: true,
    deviceId: 'rokid-dev1',
    battery: () => 87,
    clock,
    openSocket: (url, _headers, on) => {
      const s = new FakeSocket(url, on)
      sockets.push(s)
      return s
    },
    random: () => 1,
    onStart: settings => calls.start.push(settings),
    onLensAction: a => calls.lens.push(a),
    onDone: () => calls.done++,
    ...over,
  })
  return { live, sockets, advance, calls, last: () => sockets[sockets.length - 1] }
}

const deviceStart = (session_id = 'sess-1', settings: unknown = DEFAULT_SETTINGS) => ({ type: 'device_start', talk_id: 'talk-9', session_id, settings })

/** Open in standby and start a pitch from the phone. */
function started(settings: unknown = DEFAULT_SETTINGS, over: Partial<LiveOptions> = {}) {
  const env = setup(over)
  env.live.start()
  env.last().on.onOpen()
  env.last().push(deviceStart('sess-1', settings))
  return env
}



const S = { session_id: 'sess-1' }
const clockMsg = (elapsed_ms: number, time_limit_s: number | null, phase: 'talk' | 'qa' = 'talk', extra: Record<string, unknown> = {}) =>
  ({ ...S, type: 'session_clock', elapsed_ms, time_limit_s, phase, ...extra })
const withLens = (lens: Record<string, unknown>, rest: Record<string, unknown> = {}) => ({ ...DEFAULT_SETTINGS, ...rest, lens: { ...DEFAULT_SETTINGS.lens, ...lens } })
/** What the page draws for the timer now (pages/cue/index.ink timerNow, past the Start screen). */
const timerDrawn = (live: LiveSession) => timerRow(live.timer(), lensLook(live.settings, false), false)
/** The status row the page draws during the pitch. */
const statusRow = (live: LiveSession) => {
  const look = lensLook(live.settings, false)
  const shaped = shapeView(live.view(), look, true)
  return pageRows(lensLines(shaped, undefined, { fonts: look.fonts, bright: look.bright }), look.fonts, look.bright).find(r => r.key === 'status') ?? null
}
const timeCue = (cue_id: string, text: string) => ({ ...S, type: 'cue_show', cue_id, kind: 'timing', label: 'TIME', text, sources: [], turn_id: 1, priority: 9, recipient_presenter_id: 'p1' })

test('agent version 1.4 or later: the server can tell this lens draws the timer', () => {
  const m = /^rokid-1\.(\d+)\.\d+$/.exec(AGENT_VERSION)
  assert.ok(m && Number(m[1]) >= 4, AGENT_VERSION)
})

test('no timer before the first session_clock, then time left, ticking locally each second', () => {
  const { live, last, advance } = started()
  assert.equal(live.timer(), null)
  assert.deepEqual(timerDrawn(live), NO_TIMER)
  last().push(clockMsg(0, 300))
  assert.deepEqual(live.timer(), { text: '5:00', over: false })
  advance(1_000)
  assert.deepEqual(live.timer(), { text: '4:59', over: false })
  advance(107_000)
  assert.deepEqual(live.timer(), { text: '3:12', over: false })
  // A resync moves it to the server's timeline.
  last().push(clockMsg(120_000, 300))
  assert.deepEqual(live.timer(), { text: '3:00', over: false })
  // Dim at the status size in the top corner (the cue block is at the bottom).
  assert.deepEqual(timerDrawn(live), { text: '3:00', cls: 'timer px13 op-40', corner: 'top' })
})

test('past the limit: "+0:12", full brightness and bold', () => {
  const { live, last, advance } = started()
  last().push(clockMsg(290_000, 300))
  advance(22_000)
  assert.deepEqual(live.timer(), { text: '+0:12', over: true })
  assert.deepEqual(timerDrawn(live), { text: '+0:12', cls: 'timer px13 op-100 bold', corner: 'top' })
})

test('no time limit: it counts up', () => {
  const { live, last, advance } = started()
  last().push(clockMsg(100_000, null))
  advance(8_000)
  assert.deepEqual(live.timer(), { text: '1:48', over: false })
})

test('lens.timer elapsed and off', () => {
  const e = started(withLens({ timer: 'elapsed' }))
  e.last().push(clockMsg(108_000, 300))
  assert.deepEqual(e.live.timer(), { text: '1:48', over: false })
  const off = started(withLens({ timer: 'off' }))
  off.last().push(clockMsg(108_000, 300))
  assert.equal(off.live.timer(), null)
  assert.deepEqual(timerDrawn(off.live), NO_TIMER)
  off.last().push(clockMsg(400_000, 300, 'qa', { phase_started_ms: 390_000 }))
  assert.equal(off.live.timer(), null)
})

test('Q&A: "Q&A 0:45" from when Q&A started, and the cleared next line leaves the cue place empty', () => {
  const { live, last, advance } = started()
  last().push({ ...S, type: 'next_line', line_id: 'l-1', label: 'NEXT · SLIDE 6', text: 'The ask', sources: [] })
  assert.equal(shapeView(live.view(), lensLook(live.settings, false), true).cue, 'The ask')
  last().push(clockMsg(300_000, 300, 'qa', { phase_started_ms: 290_000 }))
  last().push({ ...S, type: 'next_line', line_id: 'l-2', label: 'NEXT', text: null, sources: [] })
  assert.equal(live.clockPhase, 'qa')
  assert.deepEqual(live.timer(), { text: 'Q&A 0:10', over: false })
  advance(35_000)
  assert.deepEqual(live.timer(), { text: 'Q&A 0:45', over: false })
  const shaped = shapeView(live.view(), lensLook(live.settings, false), true)
  assert.equal(shaped.cue, null)
  assert.equal(shaped.label, null)
  assert.equal(live.line, null)
})

test('another pitch’s clock is ignored; a new pitch starts without one; none after End', () => {
  const { live, last } = started()
  last().push({ ...clockMsg(10_000, 300), session_id: 'sess-other' })
  assert.equal(live.timer(), null)
  last().push(clockMsg(10_000, 300))
  assert.ok(live.timer())
  live.end()
  assert.equal(live.timer(), null)
  // A fresh standby session (the page's next pitch) has no clock until the server sends one.
  const next = started()
  assert.equal(next.live.pitchClock, null)
})

test('question_asked reaching the glasses changes nothing on the lens', () => {
  const { live, last } = started()
  const before = JSON.stringify(live.view())
  last().push({ ...S, type: 'question_asked', question_id: 'q1', text: 'What is your churn?', asked_ms: 1000, speaker: 'other', answer: null, answer_source: null, forward: true })
  assert.equal(JSON.stringify(live.view()), before)
})

test('the timer hides on the big status screens and outside a pitch', () => {
  const { live, last } = started()
  last().push(clockMsg(10_000, 300))
  assert.deepEqual(timerRow(live.timer(), lensLook(live.settings, false), true), NO_TIMER)
  live.end()
  assert.deepEqual(timerDrawn(live), NO_TIMER)
})

test('timer corner and size follow lens.position and text_size; bright lifts it to 60 %', () => {
  for (const [position, corner] of [['bottom', 'top'], ['middle', 'top'], ['top', 'bottom']] as const) {
    for (const size of ['normal', 'large', 'xl'] as const) {
      const { live, last } = started(withLens({ position, text_size: size }))
      last().push(clockMsg(60_000, 300))
      assert.deepEqual(timerDrawn(live), { text: '4:00', cls: `timer px${TEXT_SIZES[size].status.px} op-40`, corner }, `${position} ${size}`)
    }
  }
  const b = started(withLens({ brightness: 'bright' }))
  b.last().push(clockMsg(60_000, 300))
  assert.equal(timerDrawn(b.live).cls, 'timer px13 op-60')
})

test('over-time reminders show and are bold with the status line for problems only', () => {
  const { live, last } = started(withLens({ status_line: 'problems' }))
  assert.equal(live.settings!.lens.status_line, 'problems')
  for (const [i, text] of ["Time's up · wrap up", 'Over 0:30 · wrap up', 'Over 1:00 · wrap up', 'Over 1:30 · wrap up', 'Time up'].entries()) {
    last().push(timeCue(`t-${i}`, text))
    last().push({ ...S, type: 'pause_start', pause_id: `pz-${i}`, turn_id: 1, at_ms: 100 * (i + 1) })
    const row = statusRow(live)
    assert.equal(row?.text, text, text)
    assert.match(row!.cls, /\bbold\b/, text)
    assert.match(row!.cls, /\bop-60\b/, text)
    last().push({ ...S, type: 'pause_end', pause_id: `pz-${i}`, at_ms: 100 * (i + 1) + 50 })
    last().push({ ...S, type: 'cue_clear', cue_id: `t-${i}`, reason: 'shown' })
  }
  // Fluent with nothing to say: still a blank status line.
  assert.equal(statusRow(live), null)
})

test('a resync a little behind the lens never makes the countdown step back a second', () => {
  const { live, last, advance } = started()
  last().push(clockMsg(100_000, 300))
  advance(20_300)
  assert.deepEqual(live.timer(), { text: '3:00', over: false })
  // The server's timeline is the audio it has received, a few hundred ms behind.
  last().push(clockMsg(119_900, 300))
  assert.deepEqual(live.timer(), { text: '3:00', over: false })
  advance(700)
  assert.deepEqual(live.timer(), { text: '2:59', over: false })
  // Far behind (the mic was off for 10 s): the lens follows the server.
  last().push(clockMsg(111_000, 300))
  assert.deepEqual(live.timer(), { text: '3:09', over: false })
})

test('after a reconnect the server’s clock from before the gap does not hold the timer back', () => {
  const pcm = (ms: number) => new ArrayBuffer((16000 * ms) / 1000 * 2)
  const { live, sockets, last, advance } = started()
  last().push(clockMsg(0, 300))
  for (let i = 0; i < 40; i++) live.pushAudio(pcm(250)) // 10 s sent
  last().on.onClose(1006, 'network')
  // 8 s down: the glasses keep counting the audio they drop.
  for (let i = 0; i < 32; i++) live.pushAudio(pcm(250))
  advance(1000)
  assert.equal(sockets.length, 2)
  last().on.onOpen()
  // The server reattaches the page with its clock from before the gap.
  last().push(clockMsg(10_000, 300))
  assert.equal(live.audioMs(), 18_000)
  assert.deepEqual(live.timer(), { text: '4:42', over: false })
})
