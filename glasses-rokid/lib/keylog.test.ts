import { test } from 'node:test'
import assert from 'node:assert/strict'
import { KEYLOG_QUEUE, KEYLOG_RETRIES, KeyLog, keyNote } from './keylog.ts'
import type { SocketEvents } from './rokid-io.ts'

function fake() {
  const sockets: Array<{ url: string; headers: Record<string, string>; on: SocketEvents; sent: string[]; closed: boolean }> = []
  const timers: Array<() => void> = []
  const log = new KeyLog({
    server: 'wss://example.test/',
    token: 'tok',
    open: (url, headers, on) => {
      const s = { url, headers, on, sent: [] as string[], closed: false }
      sockets.push(s)
      return { send: (d: string | ArrayBuffer) => void s.sent.push(String(d)), close: () => void (s.closed = true) }
    },
    setTimeout: fn => void timers.push(fn),
  })
  return { log, sockets, timers }
}

test('a note reads like the self-test probe, so the same log search finds it', () => {
  assert.equal(keyNote(6.789, 'key up ArrowDown', 'swipe forward, frame 0 → 1'), 'probe t=6.79 key up ArrowDown → swipe forward, frame 0 → 1')
  assert.equal(keyNote(1, 'key down Backspace', ''), 'probe t=1.00 key down Backspace')
})

test('it opens /session with the token as a header and starts no session', () => {
  const { log, sockets } = fake()
  log.start()
  assert.equal(sockets[0].url, 'wss://example.test/session')
  assert.deepEqual(sockets[0].headers, { Authorization: 'Bearer tok' })
  sockets[0].on.onOpen()
  log.note('probe t=1.00 key up Enter → hide-cue')
  const msg = JSON.parse(sockets[0].sent[0])
  assert.deepEqual(msg, { v: 0, msg_id: 'keylog-1', type: 'probe t=1.00 key up Enter → hide-cue' })
  assert.ok(sockets[0].sent.every(m => !m.includes('session_start')))
})

test('notes before the socket opens wait, then go in order; the queue keeps the newest', () => {
  const { log, sockets } = fake()
  log.start()
  for (let i = 0; i < KEYLOG_QUEUE + 5; i++) log.note(`n${i}`)
  sockets[0].on.onOpen()
  const types = sockets[0].sent.map(m => JSON.parse(m).type)
  assert.equal(types.length, KEYLOG_QUEUE)
  assert.equal(types[0], 'n5')
  assert.equal(types[types.length - 1], `n${KEYLOG_QUEUE + 4}`)
})

test('a closed socket reconnects a few times, then gives up', () => {
  const { log, sockets, timers } = fake()
  log.start()
  for (let i = 0; i < KEYLOG_RETRIES + 2; i++) {
    sockets[sockets.length - 1].on.onClose(1006, 'gone')
    const t = timers.shift()
    if (t) t()
  }
  assert.equal(sockets.length, 1 + KEYLOG_RETRIES)
})

test('stop() closes the socket and never reconnects', () => {
  const { log, sockets, timers } = fake()
  log.start()
  sockets[0].on.onOpen()
  log.stop()
  assert.equal(sockets[0].closed, true)
  sockets[0].on.onClose(1000, 'bye')
  assert.equal(timers.length, 0)
})
