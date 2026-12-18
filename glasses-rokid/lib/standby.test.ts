// Standby (the phone runs the glasses): device_hello, device_start → session_start, device_end,
// lens_action, and the way back to standby. Same fake socket and clock as lib/live.test.ts.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { HELLO_MS, LiveSession, REPLACED_STATUS, SCREEN, STANDBY_STATUS } from './live.ts'
import type { Clock, LensAction, LiveOptions, SocketHandlers } from './live.ts'
import { AGENT_VERSION } from './config.ts'
import { DEFAULT_SETTINGS } from './g2/settings.ts'
import type { SubtextSettings } from './g2/settings.ts'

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

const pcm = (ms: number) => new ArrayBuffer((16000 * ms) / 1000 * 2)
const coach = { ...DEFAULT_SETTINGS, preset: 'coach', cues: { ...DEFAULT_SETTINGS.cues, repeat_cooldown_s: 60 }, lens: { ...DEFAULT_SETTINGS.lens, text_size: 'large', bogus: 1 } }
const deviceStart = (session_id = 'sess-1', settings: unknown = coach) => ({ type: 'device_start', talk_id: 'talk-9', session_id, settings })

/** Open in standby and start a pitch from the phone. */
function started(over: Partial<LiveOptions> = {}) {
  const env = setup(over)
  env.live.start()
  env.last().on.onOpen()
  env.last().push(deviceStart())
  return env
}

test('standby: on open says device_hello and "Ready · start on your phone", and starts nothing', () => {
  const { live, last } = setup()
  live.start()
  assert.equal(last().url, 'wss://speech.example/session')
  assert.equal(live.view().status, 'Connecting')
  last().on.onOpen()
  const [hello] = last().json()
  assert.deepEqual(
    { type: hello.type, device_id: hello.device_id, agent_version: hello.agent_version, settings_support: hello.settings_support, battery: hello.battery, screen: hello.screen },
    { type: 'device_hello', device_id: 'rokid-dev1', agent_version: AGENT_VERSION, settings_support: true, battery: 87, screen: SCREEN },
  )
  assert.deepEqual(SCREEN, { w: 480, h: 352 })
  assert.match(hello.msg_id, /^rokid-dev1-/)
  assert.equal(live.stage, 'standby')
  assert.equal(live.phase, 'idle') // taps do nothing, Rokid's back closes Subtext
  assert.equal(live.view().status, STANDBY_STATUS)
  assert.equal(live.view().cue, null)
  assert.equal(live.pushAudio(pcm(250)), false)
  assert.deepEqual(last().types(), ['device_hello'])
})

test('standby: device_hello again every 30 s while open, and not after the socket drops', () => {
  const { live, last, advance } = setup({ battery: () => null })
  live.start()
  last().on.onOpen()
  assert.equal('battery' in last().json()[0], false) // unreadable: left out
  advance(HELLO_MS)
  advance(HELLO_MS)
  assert.deepEqual(last().types(), ['device_hello', 'device_hello', 'device_hello'])
  const first = last()
  first.on.onClose(1006, 'network')
  advance(500) // reconnect not yet due (1 s)
  assert.equal(first.types().length, 3)
})

test('device_start: session_start with its session, talk and normalized settings; the mic starts', () => {
  const { live, last, calls } = started()
  const start = last().json().find(m => m.type === 'session_start')
  assert.equal(start.session_id, 'sess-1')
  assert.equal(start.talk_id, 'talk-9')
  assert.equal(start.mic_source, 'glasses')
  assert.equal(start.resumed, undefined)
  assert.equal(start.settings.lens.text_size, 'large')
  assert.equal(start.settings.lens.bogus, undefined) // normalized before it is copied
  assert.equal(start.settings.preset, 'coach')
  assert.equal(calls.start.length, 1)
  assert.equal(calls.start[0]!.cues.repeat_cooldown_s, 60)
  assert.equal(live.model.cooldownMs, 60_000) // cues.repeat_cooldown_s → SessionModel cooldownMs
  assert.equal(live.stage, 'live')
  assert.equal(live.view().status, 'Listening')
  assert.equal(live.pushAudio(pcm(250)), true)
  assert.equal(last().frames(), 1)
  // The server's cues for this session reach the lens.
  last().push({ session_id: 'sess-1', type: 'cue_show', cue_id: 'c1', kind: 'next', label: 'NEXT · SLIDE 2', text: 'Traction', sources: [], turn_id: 1, priority: 1, recipient_presenter_id: 'p1' })
  last().push({ session_id: 'sess-1', type: 'pause_start', pause_id: 'pz-1', turn_id: 1, at_ms: 200 })
  assert.equal(live.view().cue, 'Traction')
  assert.equal(live.cueId(), 'c1')
})

test('device_start with bad settings still starts, with the defaults', () => {
  const { live } = started({})
  assert.ok(live.settings)
  const { live: l2, last } = setup()
  l2.start()
  last().on.onOpen()
  last().push(deviceStart('sess-2', 'not an object'))
  assert.deepEqual(l2.settings, { ...DEFAULT_SETTINGS })
  assert.equal(l2.model.cooldownMs, DEFAULT_SETTINGS.cues.repeat_cooldown_s * 1000)
})

test('a repeated device_start, or another one mid-pitch, is ignored', () => {
  const { live, last, calls } = started()
  last().push(deviceStart('sess-1'))
  last().push(deviceStart('sess-other'))
  assert.equal(last().types().filter(t => t === 'session_start').length, 1)
  assert.equal(calls.start.length, 1)
  assert.equal(live.sessionId, 'sess-1')
})

test('without standby device_start does nothing (the talk started on open)', () => {
  const { live, last, calls } = setup({ standby: false, talkId: 'talk-x', sessionId: 's1' })
  live.start()
  last().on.onOpen()
  assert.deepEqual(last().types(), ['session_start']) // no device_hello
  assert.equal(last().json()[0].settings, undefined)
  last().push(deviceStart())
  assert.equal(live.sessionId, 's1')
  assert.equal(calls.start.length, 1)
  assert.deepEqual(calls.start, [null])
})

test('reconnect mid-pitch: device_hello first, then session_start resumed and the capture gap', () => {
  const { live, sockets, last, advance } = started()
  live.pushAudio(pcm(250))
  last().on.onClose(1006, 'network')
  assert.equal(live.view().status, 'Reconnecting')
  live.pushAudio(pcm(250))
  advance(1000)
  assert.equal(sockets.length, 2)
  last().on.onOpen()
  const msgs = last().json()
  assert.deepEqual(msgs.map(m => m.type), ['device_hello', 'session_start', 'capture_gap'])
  assert.equal(msgs[1].session_id, 'sess-1')
  assert.equal(msgs[1].resumed, 'reconnect')
  assert.equal(msgs[1].settings.lens.text_size, 'large')
  assert.deepEqual([msgs[2].from_ms, msgs[2].to_ms], [250, 500])
  assert.equal(live.reconnects, 1)
})

test('reconnect in standby: device_hello again, no session', () => {
  const { live, last, advance } = setup()
  live.start()
  last().on.onOpen()
  last().on.onClose(1006, '')
  assert.equal(live.view().status, 'Service offline')
  advance(1000)
  last().on.onOpen()
  assert.deepEqual(last().types(), ['device_hello'])
  assert.equal(live.view().status, STANDBY_STATUS)
})

test('device_end for this pitch → session_end; for another session it is ignored', () => {
  const { live, last } = started()
  live.pushAudio(pcm(500))
  last().push({ type: 'device_end', session_id: 'sess-other' })
  assert.equal(live.ended, false)
  last().push({ type: 'device_end', session_id: 'sess-1' })
  const end = last().json().find(m => m.type === 'session_end')
  assert.equal(end.session_id, 'sess-1')
  assert.equal(end.at_ms, 500)
  assert.equal(live.view().status, 'Ended · review on phone')
  assert.equal(live.stage, 'ended')
})

test('device_end in standby (no pitch) does nothing', () => {
  const { live, last } = setup()
  live.start()
  last().on.onOpen()
  last().push({ type: 'device_end', session_id: 'sess-1' })
  assert.equal(live.ended, false)
  assert.deepEqual(last().types(), ['device_hello'])
})

test('lens_action hide / show reach the page, only for the running pitch', () => {
  const { live, last, calls } = setup()
  live.start()
  last().on.onOpen()
  last().push({ type: 'lens_action', session_id: 'sess-1', action: 'hide' }) // before Start
  last().push(deviceStart())
  last().push({ type: 'lens_action', session_id: 'sess-1', action: 'hide' })
  last().push({ type: 'lens_action', session_id: 'sess-1', action: 'show' })
  last().push({ type: 'lens_action', session_id: 'sess-other', action: 'hide' })
  last().push({ type: 'lens_action', session_id: 'sess-1', action: 'explode' })
  assert.deepEqual(calls.lens, ['hide', 'show'])
  live.end()
  last().push({ type: 'lens_action', session_id: 'sess-1', action: 'hide' }) // after End
  assert.deepEqual(calls.lens, ['hide', 'show'])
})

test('relay messages never reach the cue rules', () => {
  const { live, last } = started()
  last().push({ type: 'device_status', connected: true, session_id: 'sess-1' })
  assert.equal(live.view().status, 'Listening')
  assert.equal(live.stage, 'live')
})

test('after the review: the socket closes and onDone fires once; a fresh session is back in standby', () => {
  const { live, last, calls, advance } = started()
  last().push({ type: 'device_end', session_id: 'sess-1' })
  assert.equal(calls.done, 0)
  assert.equal(last().closed, false)
  last().push({ session_id: 'sess-1', type: 'session_review', items: [] })
  assert.equal(last().closed, true)
  assert.equal(calls.done, 1)
  advance(60_000)
  assert.equal(calls.done, 1)
  // What the page does next: a new LiveSession, a new socket, standby again.
  const next = setup()
  next.live.start()
  next.last().on.onOpen()
  assert.deepEqual(next.last().types(), ['device_hello'])
  assert.equal(next.live.view().status, STANDBY_STATUS)
  next.last().push(deviceStart('sess-2'))
  assert.equal(next.last().json().find(m => m.type === 'session_start').session_id, 'sess-2')
  assert.equal(live.done, true)
})

test('after End without a review: onDone after the grace period', () => {
  const { live, last, calls, advance } = started()
  live.end()
  advance(4999)
  assert.equal(calls.done, 0)
  advance(1)
  assert.equal(last().closed, true)
  assert.equal(calls.done, 1)
})

test('End while the socket is down: onDone at once (the server ends the session itself)', () => {
  const { live, last, calls } = started()
  last().on.onClose(1006, '')
  live.end()
  assert.equal(calls.done, 1)
})

test('a review for a pitch we never ended (ended by the server while we were away): finish it, back to standby', () => {
  // Sim found it: Wi-Fi drops mid-pitch, the phone presses End (speech-service ends the session
  // without us), Wi-Fi comes back; our reattach gets the review. Before the fix the pitch stayed
  // "live" on the lens forever, and the phone's next Start was ignored.
  const { live, last, calls, advance } = started()
  last().on.onClose(1006, 'network')
  advance(1000) // reconnect (random 1 → full first delay)
  last().on.onOpen()
  assert.deepEqual(last().types(), ['device_hello', 'session_start'])
  last().push({ session_id: 'other', type: 'session_review', items: [] }) // not ours: nothing
  assert.equal(live.ended, false)
  last().push({ session_id: 'sess-1', type: 'session_review', items: [] })
  assert.equal(live.ended, true)
  assert.equal(live.phase, 'ended')
  assert.equal(last().closed, true)
  assert.equal(last().types().includes('session_end'), false) // the server already ended it
  assert.equal(calls.done, 1)
  assert.equal(live.pushAudio(pcm(250)), false)
  advance(60_000)
  assert.equal(calls.done, 1)
})

test('closing the page: a phone-run pitch gets no session_end (it waits to be rejoined); in standby nothing; never onDone', () => {
  // Two quick taps are Rokid's back: Subtext closes mid-pitch. The server must keep the pitch.
  const a = started()
  a.live.dispose()
  assert.equal(a.last().types().filter(t => t === 'session_end').length, 0)
  assert.equal(a.last().closed, true)
  assert.equal(a.calls.done, 0)
  a.advance(120_000)
  assert.equal(a.sockets.length, 1) // and this page never comes back
  const b = setup()
  b.live.start()
  b.last().on.onOpen()
  b.live.dispose()
  assert.deepEqual(b.last().types(), ['device_hello'])
  assert.equal(b.last().closed, true)
  b.advance(120_000)
  assert.equal(b.sockets.length, 1)
  assert.equal(b.calls.done, 0)
})

test('End while the reconnect socket is still connecting: session_end goes out once it opens', () => {
  // Before: the late open sent device_hello and session_start resumed but no session_end, so the
  // server kept the pitch live (the phone saw "reconnecting", and Start said busy) until its 60 s
  // reconnect wait ran out after our 5 s grace closed the socket.
  const { live, sockets, last, calls, advance } = started()
  live.pushAudio(pcm(500))
  last().on.onClose(1006, 'network')
  advance(1000) // the reconnect socket is created, not yet open
  assert.equal(sockets.length, 2)
  live.end()
  assert.equal(calls.done, 0) // a socket is still coming
  last().on.onOpen()
  const msgs = last().json()
  assert.deepEqual(msgs.map(m => m.type), ['session_start', 'session_end'])
  assert.equal(msgs[0].resumed, 'reconnect')
  assert.equal(msgs[1].session_id, 'sess-1')
  assert.equal(msgs[1].at_ms, 500)
  assert.equal(new Set(msgs.map(m => m.msg_id)).size, 2)
  last().push({ session_id: 'sess-1', type: 'session_review', items: [] })
  assert.equal(last().closed, true)
  assert.equal(calls.done, 1)
  advance(HELLO_MS * 2)
  assert.equal(last().types().filter(t => t === 'device_hello').length, 0)
})

// ---- Dec 18: rejoin after Subtext was reopened, and a second device on the token ----------------

test('rejoin: device_start with resume_at_ms picks the pitch up there, as session_start resumed app_restart', () => {
  const { live, last, calls } = setup()
  live.start()
  last().on.onOpen()
  assert.deepEqual(last().types(), ['device_hello'])
  assert.equal('session_id' in last().json()[0], false) // a fresh page names no pitch
  last().push({ ...deviceStart('sess-run'), resume_at_ms: 53_000 })
  const start = last().json()[1]
  assert.equal(start.type, 'session_start')
  assert.equal(start.session_id, 'sess-run')
  assert.equal(start.talk_id, 'talk-9')
  assert.equal(start.resumed, 'app_restart')
  assert.equal(start.settings.lens.text_size, 'large') // the pitch's settings came with it
  assert.equal(live.rejoined, true)
  assert.equal(live.stage, 'live')
  assert.equal(live.view().status, 'Listening')
  assert.equal(calls.start.length, 1) // the mic starts
  assert.equal(live.audioMs(), 53_000)
  // Audio carries on from there on the pitch's timeline, not from 0.
  live.pushAudio(pcm(250))
  const sent = last().sent.filter(d => typeof d !== 'string') as ArrayBuffer[]
  assert.equal(new DataView(sent[0]).byteLength > 32, true)
  assert.equal(live.audioMs(), 53_250)
  // started_wall is the pitch's own start, 53 s before this page joined.
  assert.equal(Date.parse(start.started_wall), 1_000_000 - 53_000)
})

test('rejoin: a plain device_start (no resume_at_ms) is a new pitch from 0', () => {
  const { live, last } = started()
  assert.equal(live.rejoined, false)
  assert.equal(live.audioMs(), 0)
  assert.equal('resumed' in last().json()[1], false)
})

test('device_hello names the pitch while one runs on this page, so the server can tell a reopened page', () => {
  const { last, advance } = started()
  advance(HELLO_MS)
  const hellos = last().json().filter(m => m.type === 'device_hello')
  assert.equal(hellos.length, 2)
  assert.equal('session_id' in hellos[0], false)
  assert.equal(hellos[1].session_id, 'sess-1')
})

test('device_replaced in standby: the lens says so, no more hello, no reconnect, no standby again', () => {
  const { live, last, sockets, advance, calls } = setup()
  live.start()
  last().on.onOpen()
  last().push({ type: 'device_replaced', reason: 'newer' })
  assert.equal(live.replaced, true)
  assert.equal(last().closed, true)
  assert.equal(live.view().status, REPLACED_STATUS)
  advance(10 * HELLO_MS)
  assert.equal(sockets.length, 1)
  assert.deepEqual(last().types(), ['device_hello'])
  assert.equal(calls.done, 0)
})

test('device_replaced mid-pitch: no session_end (the pitch moved), audio stops, and onDone never recycles the page', () => {
  const { live, last, sockets, advance, calls } = started()
  live.pushAudio(pcm(250))
  last().push({ type: 'device_replaced', reason: 'newer' })
  assert.equal(last().types().includes('session_end'), false)
  assert.equal(live.pushAudio(pcm(250)), false)
  assert.equal(live.view().status, REPLACED_STATUS)
  assert.equal(live.view().cue, null)
  advance(120_000)
  assert.equal(sockets.length, 1)
  assert.equal(calls.done, 0)
})

// Teammate notes on Rokid (Dec 18): from notes-service through the server, shown at a pause.
test('a teammate note waits for a pause, shows on the teammate line, and is reported delivered then shown', () => {
  const { live, last } = started()
  const s = { session_id: 'sess-1' }
  const states = () => last().json().filter(m => m.type === 'note_state').map(m => `${m.note_id} r${m.revision} ${m.state}`)
  last().push({ ...s, type: 'teammate_note', note_id: 'n1', revision: 1, sender: { name: 'Adhvik' }, recipient_presenter_id: 'p1', text: 'Mention the pilot', sent_wall: '2026-12-18T20:00:00Z' })
  assert.equal(live.view().mate, null) // speaking: it waits
  assert.deepEqual(states(), ['n1 r1 delivered'])
  last().push({ ...s, type: 'pause_start', pause_id: 'pz-1', turn_id: 1, at_ms: 200 })
  assert.deepEqual(live.view().mate, { sender: 'Adhvik', text: 'Mention the pilot' })
  assert.deepEqual(states(), ['n1 r1 delivered', 'n1 r1 shown'])
  // A resend of the same note is acknowledged again and changes nothing on the lens.
  last().push({ ...s, type: 'teammate_note', note_id: 'n1', revision: 1, sender: { name: 'Adhvik' }, recipient_presenter_id: 'p1', text: 'Mention the pilot', sent_wall: '2026-12-18T20:00:00Z' })
  assert.deepEqual(states(), ['n1 r1 delivered', 'n1 r1 shown', 'n1 r1 delivered'])
  assert.deepEqual(live.view().mate, { sender: 'Adhvik', text: 'Mention the pilot' })
  // Withdrawn by its sender: off the lens.
  last().push({ ...s, type: 'teammate_note_withdrawn', note_id: 'n1' })
  assert.equal(live.view().mate, null)
})
