import { test } from 'node:test'
import assert from 'node:assert/strict'
import { battLine, chunkOrder, dbfs, pageLine, FRAME_BYTES, KeyCheck, levelBar, MicCheck, netLine, pcmStats, readNet, SocketCheck, summaryLine } from './selftest.ts'
import type { SocketHandlers } from './live.ts'
import { resetHeaderFallback, wxRawSocket } from './rokid-io.ts'

/** 16-bit PCM of a quiet sine plus a little noise, in the given byte order. */
function pcm(bytes: number, amp: number, littleEndian = true): ArrayBuffer {
  const buf = new ArrayBuffer(bytes)
  const v = new DataView(buf)
  for (let i = 0; i < bytes / 2; i++) v.setInt16(i * 2, Math.round(amp * 32767 * Math.sin(i / 7)) + ((i * 37) % 11) - 5, littleEndian)
  return buf
}

class FakeClock {
  t = 0
  timers: Array<{ at: number; fn: () => void; id: number }> = []
  n = 0
  now = () => this.t
  setTimeout = (fn: () => void, ms: number) => {
    const id = ++this.n
    this.timers.push({ at: this.t + ms, fn, id })
    return id
  }
  clearTimeout = (id: unknown) => {
    this.timers = this.timers.filter(x => x.id !== id)
  }
  advance(ms: number) {
    const end = this.t + ms
    for (;;) {
      const due = this.timers.filter(x => x.at <= end).sort((a, b) => a.at - b.at)[0]
      if (!due) break
      this.timers = this.timers.filter(x => x !== due)
      this.t = due.at
      due.fn()
    }
    this.t = end
  }
}

test('pcmStats tells little-endian speech from the same bytes read the other way', () => {
  const s = pcmStats(pcm(FRAME_BYTES, 0.02))
  assert.equal(s.samples, 4000)
  assert.ok(s.rmsLE > 0.005 && s.rmsLE < 0.03, `rmsLE ${s.rmsLE}`)
  assert.ok(s.rmsBE > s.rmsLE * 4, 'BE reading is noise-like and much louder')
  const be = pcmStats(pcm(FRAME_BYTES, 0.02, false))
  assert.ok(be.rmsLE > be.rmsBE * 4)
})

/** Loud speech-like audio: three tones, about -12 dB. */
function loud(littleEndian: boolean): ArrayBuffer {
  const buf = new ArrayBuffer(FRAME_BYTES)
  const v = new DataView(buf)
  for (let i = 0; i < FRAME_BYTES / 2; i++) {
    const t = i / 16000
    const x = 0.2 * Math.sin(2 * Math.PI * 220 * t) + 0.1 * Math.sin(2 * Math.PI * 700 * t) + 0.05 * Math.sin(2 * Math.PI * 2500 * t)
    v.setInt16(i * 2, Math.round(x * 32767), littleEndian)
  }
  return buf
}

test('byte order: loud speech is told apart by smoothness, quiet by level', () => {
  const l = pcmStats(loud(true))
  assert.ok(l.rmsLE * 4 > l.rmsBE, 'too loud for the level test alone')
  assert.equal(chunkOrder(l), 'LE')
  assert.equal(chunkOrder(pcmStats(loud(false))), 'BE')
  assert.equal(chunkOrder(pcmStats(pcm(FRAME_BYTES, 0.02))), 'LE')
  assert.equal(chunkOrder(pcmStats(pcm(FRAME_BYTES, 0.02, false))), 'BE')
  assert.equal(chunkOrder(pcmStats(new ArrayBuffer(FRAME_BYTES))), 'silent')
})

test('levels in dB and as a meter', () => {
  assert.equal(dbfs(0), -90)
  assert.equal(dbfs(1), 0)
  assert.equal(dbfs(0.01), -40)
  assert.equal(levelBar(0.01, 6), '||....')
  assert.equal(levelBar(0, 4), '....')
  assert.equal(levelBar(1, 4), '||||')
})

test('mic: 8,000-byte LE frames every 250 ms pass', () => {
  const m = new MicCheck()
  m.start(1000)
  assert.equal(m.state(), 'running')
  assert.equal(m.line(), 'MIC  … waiting for the first frame')
  m.watch(2000)
  assert.equal(m.failure, '')
  for (let i = 0; i < 10; i++) m.frame(i % 2 ? loud(true) : pcm(FRAME_BYTES, 0.02), 1000 + i * 250)
  assert.equal(m.state(), 'pass')
  assert.equal(m.intervalMs(), 250)
  assert.match(m.line(), /^MIC  OK 8000 B · 250 ms · LE · \|+\.* -\d+ dB$/)
  assert.deepEqual(m.report().sizes, { '8000': 10 })
})

test('mic: other frame sizes or timing are flagged, big-endian fails, silence warns', () => {
  const size = new MicCheck()
  for (let i = 0; i < 10; i++) size.frame(pcm(16000, 0.02), i * 500)
  assert.equal(size.state(), 'warn')
  assert.match(size.line(), /16000 B · 500 ms/)

  const be = new MicCheck()
  for (let i = 0; i < 10; i++) be.frame(i % 2 ? loud(false) : pcm(FRAME_BYTES, 0.02, false), i * 250)
  assert.equal(be.state(), 'fail')
  assert.match(be.line(), /not LE/)

  const quiet = new MicCheck()
  for (let i = 0; i < 10; i++) quiet.frame(new ArrayBuffer(FRAME_BYTES), i * 250)
  assert.equal(quiet.state(), 'warn')
  assert.match(quiet.line(), /silent/)

  const blocked = new MicCheck()
  blocked.start(0)
  blocked.watch(3000)
  assert.equal(blocked.state(), 'fail')
  assert.match(blocked.line(), /no audio frames in 3 s/)
  for (let i = 0; i < 10; i++) blocked.frame(pcm(FRAME_BYTES, 0.02), 4000 + i * 250)
  assert.equal(blocked.state(), 'pass', 'late frames clear the timeout')

  const tail = new MicCheck()
  tail.start(0)
  for (let i = 0; i < 10; i++) tail.frame(pcm(i === 9 ? 3200 : FRAME_BYTES, 0.02), i * 250)
  assert.equal(tail.state(), 'pass', 'one short last frame is fine')
  tail.frame(pcm(3200, 0.02), 2500)
  assert.equal(tail.state(), 'warn')
  assert.match(tail.line(), /8000 B \(\+2 other\)/)

  const stall = new MicCheck()
  stall.start(0)
  for (let i = 0; i < 10; i++) stall.frame(pcm(FRAME_BYTES, 0.02), i * 250)
  stall.watch(2250 + 4000)
  assert.equal(stall.state(), 'warn')
  assert.equal(stall.line(), 'MIC  !! 8000 B · frames stopped 4 s ago')
  stall.stop()
  stall.watch(9000)
  assert.equal(stall.state(), 'pass', 'stopping the recorder is not a stall')

  const none = new MicCheck()
  none.fail('no recorder (full screen only)')
  assert.equal(none.line(), 'MIC  NO no recorder (full screen only)')
})

/** A socket factory whose sockets the test opens and closes by hand. */
function sockets() {
  const made: Array<{ url: string; headers: Record<string, string>; on: SocketHandlers; sent: number; texts: string[]; closed: boolean }> = []
  const open = (url: string, headers: Record<string, string>, on: SocketHandlers) => {
    const s = { url, headers, on, sent: 0, texts: [] as string[], closed: false }
    made.push(s)
    return {
      send: (d: unknown) => {
        s.sent += 1
        if (typeof d === 'string') s.texts.push(d)
      },
      close: () => void (s.closed = true),
    }
  }
  return { made, open }
}

test('socket: the header works and the socket stays open for the hold, with audio going up', () => {
  const clock = new FakeClock()
  const { made, open } = sockets()
  const c = new SocketCheck({ server: 'wss://x.example', token: 't0k', openRaw: open, clock, holdMs: 180000, onChange: () => {} })
  c.start()
  assert.equal(made[0].url, 'wss://x.example/session')
  assert.deepEqual(made[0].headers, { Authorization: 'Bearer t0k' })
  clock.advance(420)
  made[0].on.onOpen()
  for (let i = 0; i < 8; i++) c.sendAudio(new ArrayBuffer(FRAME_BYTES))
  clock.advance(60000)
  assert.equal(c.state(), 'running')
  assert.match(c.line(clock.now()), /^SOCK … header 420 ms · open 60\/180 s · 63 KB up$/)
  clock.advance(120000)
  assert.equal(c.stage, 'held')
  assert.equal(c.state(), 'pass')
  assert.ok(made[0].closed)
  assert.equal(made[0].sent, 8)
  assert.equal(c.report(clock.now()).open_s, 180)
})

test('socket: a refused header falls back to ?token= and says so', () => {
  const clock = new FakeClock()
  const { made, open } = sockets()
  const c = new SocketCheck({ server: 'wss://x.example', token: 'a b', openRaw: open, clock, holdMs: 1000, onChange: () => {} })
  c.start()
  made[0].on.onClose(null, 'WebSocket custom headers are not supported by browser WebSocket')
  assert.equal(made[1].url, 'wss://x.example/session?token=a%20b')
  assert.deepEqual(made[1].headers, {})
  made[1].on.onOpen()
  clock.advance(1000)
  assert.equal(c.state(), 'warn')
  assert.match(c.line(clock.now()), /\?token \(no header\)/)
  assert.match(String(c.report(clock.now()).header_error), /not supported/)
})

test('socket: a drop during the hold fails, and no server skips the check', () => {
  const clock = new FakeClock()
  const { made, open } = sockets()
  const c = new SocketCheck({ server: 'wss://x.example', token: 't', openRaw: open, clock, holdMs: 180000, onChange: () => {} })
  c.start()
  made[0].on.onOpen()
  clock.advance(61000)
  made[0].on.onClose(1006, '')
  assert.equal(c.state(), 'fail')
  assert.match(c.line(clock.now()), /dropped after 61\/180 s: 1006 closed/)
  c.sendAudio(new ArrayBuffer(8))
  assert.equal(c.sentFrames, 0)

  const off = new SocketCheck({ server: '', token: '', openRaw: open, clock, holdMs: 1, onChange: () => {} })
  off.start()
  assert.equal(made.length, 1)
  assert.match(off.line(0), /no server/)
})

test('socket: neither way connects', () => {
  const clock = new FakeClock()
  const { made, open } = sockets()
  const c = new SocketCheck({ server: 'wss://x.example', token: 't', openRaw: open, clock, holdMs: 1000, onChange: () => {} })
  c.start()
  made[0].on.onClose(null, 'network down')
  made[1].on.onClose(null, 'network down')
  assert.equal(c.state(), 'fail')
  assert.equal(c.line(0), 'SOCK NO no connection: network down')
})

test('socket: notes go up as JSON only while held', () => {
  const clock = new FakeClock()
  const { made, open } = sockets()
  const c = new SocketCheck({ server: 'wss://x.example', token: 't', openRaw: open, clock, holdMs: 1000, onChange: () => {} })
  c.sendNote('too early')
  c.start()
  made[0].on.onOpen()
  c.sendNote('probe t=1.00 key up Enter')
  const sent = made[0].texts.map(x => JSON.parse(x))
  assert.deepEqual(sent, [{ v: 0, msg_id: 'note-1', type: 'probe t=1.00 key up Enter' }])
})

test('keys: logs every event in both phases, then lets keys through', () => {
  const k = new KeyCheck()
  assert.equal(k.state(), 'waiting')
  assert.equal(k.line(), 'KEYS · tap, double tap, swipe fwd, swipe back')
  // One tap on the device: GlobalHook, then Enter.
  assert.equal(k.key('GlobalHook', 'up'), true)
  assert.equal(k.key('Enter', 'down'), true)
  assert.equal(k.key('Enter', 'up'), true)
  assert.equal(k.state(), 'running')
  assert.equal(k.line(), 'KEYS … 3: uHook dEnt uEnt')
  assert.deepEqual(k.ups(), ['GlobalHook', 'Enter'])
  k.key('Backspace', 'up')
  k.key('ArrowDown', 'down')
  assert.equal(k.state(), 'pass')
  assert.equal(k.line(), 'KEYS OK 5: uHook dEnt uEnt uBack dDn')
  for (let i = 0; i < 20; i++) k.key('X', 'up')
  assert.equal(k.key('Backspace', 'up'), false)
  assert.match(k.line(), /^KEYS OK 26: uX uX uX uX uX uBack$/)

  assert.match(k.wakeLine(), /say "Hi Rokid"/)
  k.wake = 'Hi Rokid'
  assert.equal(k.wakeLine(), 'WAKE OK seen "Hi Rokid", blocked')
})

test('network route and battery lines', () => {
  assert.equal(netLine(readNet({ onLine: true, connection: { transport: 'proxy', type: 'bluetooth' } })), 'NET  OK proxy (through the phone) · bluetooth · online')
  assert.equal(netLine(readNet({ onLine: true, connection: { transport: 'direct', type: 'wifi' } })), 'NET  OK direct (own Wi-Fi) · wifi · online')
  assert.equal(netLine(readNet({ onLine: true })), 'NET  !! route n/a · online')
  assert.equal(netLine(readNet(undefined)), 'NET  !! route n/a')
  assert.equal(netLine(readNet({ onLine: false, connection: { transport: 'direct' } })), 'NET  !! direct (own Wi-Fi) · offline')
  assert.equal(battLine(null, null, 0), 'BATT !! n/a on this runtime')
  assert.equal(battLine({ level: 0.83, charging: false }, { level: 0.8, charging: false }, 180000), 'BATT OK 80 % · 3 pts in 3.0 min')
})

test('summary: running until the hold and the prompts are done', () => {
  const clock = new FakeClock()
  const { made, open } = sockets()
  const sock = new SocketCheck({ server: 'wss://x.example', token: 't', openRaw: open, clock, holdMs: 1000, onChange: () => {} })
  const mic = new MicCheck()
  const keys = new KeyCheck()
  sock.start()
  made[0].on.onOpen()
  mic.start(0)
  for (let i = 0; i < 10; i++) mic.frame(pcm(FRAME_BYTES, 0.02), i * 250)
  assert.equal(summaryLine(sock, mic, keys, 5000, 0), 'SELF-TEST · 5 s · try the strip')
  for (const c of ['Enter', 'Backspace', 'ArrowDown', 'ArrowUp']) keys.key(c)
  assert.equal(summaryLine(sock, mic, keys, 6000, 0), 'SELF-TEST · 6 s · hold on')
  clock.advance(1000)
  assert.equal(summaryLine(sock, mic, keys, 7000, 0), 'SELF-TEST DONE · all OK · double tap closes')
})

test('wxRawSocket sends exactly the headers given and never falls back', () => {
  resetHeaderFallback()
  const tasks: any[] = []
  ;(globalThis as any).wx = {
    connectSocket: (o: any) => {
      const t: any = { o, h: {}, closedWith: null }
      for (const k of ['Open', 'Message', 'Close', 'Error']) t['on' + k] = (f: any) => (t.h[k] = f)
      t.send = () => {}
      t.close = (x: any) => (t.closedWith = x)
      tasks.push(t)
      return t
    },
  }
  const log: string[] = []
  const on = { onOpen: () => log.push('open'), onMessage: () => {}, onClose: (c: number | null, r: string) => log.push(`close ${c} ${r}`) }
  wxRawSocket('wss://x/session', { Authorization: 'Bearer t' }, on)
  assert.deepEqual(tasks[0].o, { url: 'wss://x/session', header: { Authorization: 'Bearer t' } })
  tasks[0].h.Error({ errMsg: 'WebSocket custom headers are not supported by browser WebSocket' })
  tasks[0].h.Close({ code: 1006 })
  assert.equal(tasks.length, 1)
  assert.deepEqual(log, ['close null WebSocket custom headers are not supported by browser WebSocket'])
  const s = wxRawSocket('wss://x/session?token=t', {}, on)
  assert.deepEqual(tasks[1].o, { url: 'wss://x/session?token=t' })
  s.close()
  assert.deepEqual(tasks[1].closedWith, { code: 1000, reason: 'self-test done' })
})

test('page line, and the mic retries once the page is full screen', () => {
  assert.equal(pageLine('_blank', 480, 352), 'PAGE OK _blank · 480×352')
  assert.equal(pageLine('_current', 448, 150), 'PAGE !! _current · 448×150 · double tap the card for full screen')
  assert.equal(pageLine('', 480, 640), 'PAGE · target ? · 480×640')
  const m = new MicCheck()
  m.start(0)
  m.fail('no recorder (full screen only)')
  assert.equal(m.retry(5000), true)
  assert.equal(m.state(), 'running')
  m.frame(pcm(FRAME_BYTES, 0.02), 5250)
  m.fail('x')
  assert.equal(m.retry(6000), false, 'never after frames have come')
})
