// lib/rokid-io.ts against a fake `wx`, shaped like the one in aix preview (Dec 9).
import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { readBatteryPct, resetHeaderFallback, startRecorder, withQueryToken, wxOpenSocket } from './rokid-io.ts'

type Handler = (x?: any) => void
class FakeTask {
  opts: any
  h: Record<string, Handler> = {}
  sent: any[] = []
  closedWith: any = null
  constructor(opts: any) {
    this.opts = opts
  }
  onOpen(f: Handler) { this.h.open = f }
  onMessage(f: Handler) { this.h.message = f }
  onClose(f: Handler) { this.h.close = f }
  onError(f: Handler) { this.h.error = f }
  send(x: any) { this.sent.push(x) }
  close(x: any) { this.closedWith = x }
}

let tasks: FakeTask[] = []
beforeEach(() => {
  tasks = []
  resetHeaderFallback()
  ;(globalThis as any).wx = { connectSocket: (o: any) => { const t = new FakeTask(o); tasks.push(t); return t } }
})

const events = () => {
  const log: string[] = []
  return { log, on: { onOpen: () => log.push('open'), onMessage: (d: any) => log.push(`msg ${d}`), onClose: (c: any, r: string) => log.push(`close ${c} ${r}`) } }
}

test('sends the token as an Authorization header, and messages pass through', () => {
  const { log, on } = events()
  const s = wxOpenSocket('wss://x/session', { Authorization: 'Bearer t0k' }, on)
  assert.deepEqual(tasks[0].opts, { url: 'wss://x/session', header: { Authorization: 'Bearer t0k' } })
  tasks[0].h.open()
  tasks[0].h.message({ data: '{"type":"pause_start"}' })
  s.send('hello')
  assert.deepEqual(tasks[0].sent, ['hello']) // the data itself, not { data }
  tasks[0].h.close({ code: 1006, reason: 'gone' })
  assert.deepEqual(log, ['open', 'msg {"type":"pause_start"}', 'close 1006 gone'])
})

test('where headers are refused (aix preview), reconnects at once with ?token=, and keeps using it', () => {
  const { log, on } = events()
  wxOpenSocket('wss://x/session', { Authorization: 'Bearer a b' }, on)
  tasks[0].h.error({ errMsg: 'WebSocket custom headers are not supported by browser WebSocket' })
  tasks[0].h.close({ code: 1006, reason: '' }) // the refused socket's own close is ignored
  assert.equal(tasks.length, 2)
  assert.deepEqual(tasks[1].opts, { url: 'wss://x/session?token=a%20b' })
  tasks[1].h.open()
  assert.deepEqual(log, ['open'])
  wxOpenSocket('wss://x/session', { Authorization: 'Bearer a b' }, events().on)
  assert.deepEqual(tasks[2].opts, { url: 'wss://x/session?token=a%20b' })
})

test('any other failure is reported, not retried here (lib/live.ts does the backoff)', () => {
  const { log, on } = events()
  wxOpenSocket('wss://x/session', { Authorization: 'Bearer t' }, on)
  tasks[0].h.error({ errMsg: 'connection refused' })
  tasks[0].h.close({ code: 1006 })
  assert.equal(tasks.length, 1)
  assert.deepEqual(log, ['close null connection refused'])
})

test('withQueryToken', () => {
  assert.equal(withQueryToken('wss://x/s?a=1', { Authorization: 'Bearer z' }), 'wss://x/s?a=1&token=z')
  assert.equal(withQueryToken('wss://x/s', {}), 'wss://x/s')
})

test('the recorder: 16 kHz mono PCM, 250 ms frames; null when there is none', () => {
  let started: any = null
  const h: Record<string, Handler> = {}
  ;(globalThis as any).wx = {
    media: {
      getRecorderManager: () => ({
        onFrameRecorded: (f: Handler) => (h.frame = f),
        onStart: (f: Handler) => (h.start = f),
        onError: (f: Handler) => (h.error = f),
        start: (o: any) => (started = o),
        stop: () => (h.stopped = () => {}),
      }),
    },
  }
  const got: string[] = []
  const rec = startRecorder({ frame: b => got.push(`frame ${b.byteLength}`), ok: () => got.push('ok'), failed: r => got.push(`failed ${r}`) })
  assert.deepEqual(started, { sampleRate: 16000, numberOfChannels: 1, format: 'pcm', frameSize: 250 })
  h.start()
  h.frame({ frameBuffer: new ArrayBuffer(8000) })
  h.error({ errMsg: 'mic busy' })
  assert.deepEqual(got, ['ok', 'frame 8000', 'failed mic busy'])
  rec!.stop()
  ;(globalThis as any).wx = { media: { getRecorderManager: () => undefined } }
  assert.equal(startRecorder({ frame: () => {}, ok: () => {}, failed: () => {} }), null)
})

test('battery for device_hello: wx.getBatteryInfoSync / getBatteryInfo in %, null when unreadable', () => {
  const got: Array<number | null> = []
  ;(globalThis as any).wx = { getBatteryInfoSync: () => ({ level: 73, isCharging: false }) }
  readBatteryPct(p => got.push(p))
  ;(globalThis as any).wx = { getBatteryInfo: (o: any) => o.success({ level: 41.6 }) }
  readBatteryPct(p => got.push(p))
  ;(globalThis as any).wx = {}
  readBatteryPct(p => got.push(p))
  assert.deepEqual(got, [73, 42, null])
})
