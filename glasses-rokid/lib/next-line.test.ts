// The steady next line on the Rokid lens (settings cues.next_line 'always', Dec 19): next_line from the
// server stays up between cues, a cue takes its place, and a script sentence is cut at a word, not reworded.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { LiveSession } from './live.ts'
import type { Clock, LensAction, LiveOptions, SocketHandlers } from './live.ts'
import { DEFAULT_SETTINGS } from './g2/settings.ts'
import { shapeView, lensLook, TEXT_SIZES } from './lens-settings.ts'
import { lensLines, pageRows } from './lines.ts'
import { LINE_WIDTH, measure } from './fit.ts'
import { EMPTY_VIEW, type LensView } from './view.ts'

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


const S = { session_id: 'sess-1' }
const lineMsg = (line_id: string, label: string, text: string | null) => ({ ...S, type: 'next_line', line_id, label, text, sources: [] })
/** What the page draws: the live view shaped by this pitch's settings, as pages/cue/index.ink does. */
const drawn = (live: LiveSession, autoHidden = false) => shapeView(live.view(), lensLook(live.settings, false), true, autoHidden)

test('next line: up at once, without waiting for a pause, and never the auto-hide timer’s', () => {
  const { live, last } = started()
  last().push(lineMsg('l-1', 'NEXT · SLIDE 1', 'Problem · speakers lose their place'))
  const v = drawn(live)
  assert.equal(v.cue, 'Problem · speakers lose their place')
  assert.equal(v.label, 'NEXT · SLIDE 1')
  assert.equal(live.cueId(), null) // nothing for the auto-hide timer to take down
})

test('next line: a cue takes its place while it shows, and the line comes back after', () => {
  const { live, last } = started()
  last().push(lineMsg('l-1', 'NEXT · SLIDE 2', 'How it works · glasses listen'))
  const before = live.contentKey()
  last().push({ ...S, type: 'cue_show', cue_id: 'c1', kind: 'answer', label: 'ANSWER · SLIDE 3', text: 'First customer · $30/month', sources: [], turn_id: 1, priority: 6, recipient_presenter_id: 'p1' })
  last().push({ ...S, type: 'pause_start', pause_id: 'pz-1', turn_id: 1, at_ms: 200 })
  assert.equal(drawn(live).cue, 'First customer · $30/month')
  assert.notEqual(live.contentKey(), before)
  // Auto-hidden: the line, not a blank lens.
  assert.equal(drawn(live, true).cue, 'How it works · glasses listen')
  last().push({ ...S, type: 'cue_clear', cue_id: 'c1', reason: 'spoken' })
  assert.equal(drawn(live).cue, 'How it works · glasses listen')
})

test('next line: a new point is new content (a tap-hidden line shows again); null clears it', () => {
  const { live, last } = started()
  last().push(lineMsg('l-1', 'NEXT · SLIDE 1', 'Problem'))
  const k1 = live.contentKey()
  last().push(lineMsg('l-2', 'NEXT · SLIDE 2', 'How it works'))
  assert.notEqual(live.contentKey(), k1)
  last().push(lineMsg('l-3', '', null))
  assert.equal(drawn(live).cue, null)
})

test('next line: another pitch’s line is ignored, and a new pitch starts without one', () => {
  const { live, last } = started()
  last().push({ ...lineMsg('l-1', 'NEXT · SLIDE 1', 'Problem'), session_id: 'sess-other' })
  assert.equal(drawn(live).cue, null)
  last().push(lineMsg('l-2', 'NEXT · SLIDE 1', 'Problem'))
  assert.equal(drawn(live).cue, 'Problem')
  live.line = { id: 'x', label: 'NEXT', cue: 'stale', script: false }
  live.model.end(0)
  assert.equal(drawn(live).cue, null) // ended: the line is gone with the pitch
})

test('next line from a script: the whole sentence in the line font over two even rows, never reworded', () => {
  const { live, last } = started()
  const sentence = 'We help speakers keep their place when a question changes the order.'
  last().push(lineMsg('l-1', 'SCRIPT · PARA 1', sentence))
  const v = drawn(live)
  assert.equal(v.script, true)
  assert.equal(v.steady, true)
  const rows = lensLines(v).filter(l => l.role === 'cue' || l.role === 'cue2')
  assert.deepEqual(rows.map(r => r.role), ['cue', 'cue2'])
  assert.ok(rows.every(r => r.steady))
  // Every word, in order, nothing cut at the normal size.
  assert.equal(rows.map(r => r.text).join(' '), sentence)
  // No row ends on a small word.
  assert.ok(!/\b(a|the|when|and|of|to)$/.test(rows[0].text), rows[0].text)
  // The page draws both rows in the line font's size class, as one "steady" style.
  const page = pageRows(lensLines(v))
  assert.deepEqual(page.filter(r => r.key === 'cue' || r.key === 'cue2').map(r => [r.cls.split(' ')[0], r.size]), [['steady', 'px22'], ['steady', 'px22']])
})

test('next line: too long for four rows ends with "…" after a real word, at every text size', () => {
  const { live, last } = started()
  const sentence = 'Our glasses listen during the talk and offer a few words when the room falls quiet, and the speaker decides the rest, while the team watches the clock, takes questions from the judges, and sends a note when something matters, and then the whole thing starts again for the next team in the room after a short break.'
  last().push(lineMsg('l-1', 'SCRIPT · PARA 3', sentence))
  for (const size of ['normal', 'large', 'xl'] as const) {
    const rows = lensLines(drawn(live), undefined, { fonts: TEXT_SIZES[size] }).filter(l => l.steady)
    assert.equal(rows.length, 4, size)
    const shown = rows.map(r => r.text).join(' ')
    assert.ok(shown.endsWith('…'), shown)
    assert.ok(!/\b(a|the|when|and|of|to|on)…$/.test(shown), shown)
    const words = shown.replace(/…$/, '').split(' ')
    assert.deepEqual(words, sentence.split(' ').slice(0, words.length).map((w, i) => (i === words.length - 1 ? w.replace(/[,;:]$/, '') : w)))
    for (const r of rows) assert.ok(measure(r.text, TEXT_SIZES[size].line) <= LINE_WIDTH, `${size}: ${r.text}`)
  }
})

test('a cue keeps its own look: only the steady line uses the line font', () => {
  const { live, last } = started()
  last().push(lineMsg('l-1', 'NEXT · SLIDE 1', 'Problem · speakers lose their place'))
  const steady = lensLines(drawn(live))
  assert.deepEqual(steady.filter(l => l.steady).map(l => l.text), ['Problem · speakers lose their place'])
  const cueOnly = lensLines({ label: 'ANSWER · SLIDE 3', cue: 'First customer · $30/month', mate: null, status: null, focus: 'cue', sim: false } as LensView)
  assert.equal(cueOnly.some(l => l.steady), false)
  assert.equal(pageRows(cueOnly).find(r => r.key === 'cue')!.cls.split(' ')[0], 'cue')
})

test('start screen: the status is big outside a pitch, "Ready" over "Start on your phone"', () => {
  const ready = { label: null, cue: null, mate: null, status: 'Ready · start on your phone', focus: null, sim: false, hero: true } as LensView
  for (const size of ['normal', 'large', 'xl'] as const) {
    const fonts = TEXT_SIZES[size]
    const lines = lensLines(ready, undefined, { fonts })
    assert.deepEqual(lines.map(l => [l.role, l.text, l.hero]), [['status', 'Ready', 'hero'], ['status2', 'Start on your phone', 'heroSub']])
    const rows = pageRows(lines, fonts)
    assert.equal(rows[0].size, `px${fonts.hero.px}`)
    assert.ok(fonts.hero.px >= 44, 'way bigger than the 13 px status line')
    assert.equal(rows[0].cls.split(' ')[0], 'hero')
    for (const l of lines) assert.ok(measure(l.text, l.hero === 'hero' ? fonts.hero : fonts.line) <= LINE_WIDTH, `${size}: ${l.text}`)
  }
  // A long message with no " · " wraps over two big rows.
  const replaced = lensLines({ ...ready, status: 'Subtext is open on another device' })
  assert.equal(replaced.map(l => l.text).join(' '), 'Subtext is open on another device')
  assert.ok(replaced.every(l => l.hero === 'hero'))
  // In a pitch (no hero) the status stays the small line.
  const small = lensLines({ ...ready, status: 'Listening', hero: false })
  assert.deepEqual(small.map(l => [l.role, l.hero]), [['status', undefined]])
})

test('Dec 19: a long sentence gets up to four rows at XL and is never cut mid-sentence when it fits', () => {
  const text = 'In November 2025, one permission change took much of the web down for about three hours.'
  for (const size of ['normal', 'large', 'xl'] as const) {
    const look = lensLook({ ...DEFAULT_SETTINGS, lens: { ...DEFAULT_SETTINGS.lens, text_size: size } }, false)
    const rows = lensLines({ ...EMPTY_VIEW, label: 'NEXT · SLIDE 2', cue: text, focus: 'cue', steady: true }, undefined, { fonts: look.fonts })
      .filter(l => l.steady)
    assert.ok(rows.length <= 4)
    assert.equal(rows.map(r => r.text).join(' '), text, `${size}: ${rows.map(r => r.text).join(' | ')}`)
  }
})
