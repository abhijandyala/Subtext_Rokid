import { describe, expect, it } from 'vitest'
import { presetSettings } from '../contract/settings'
import type { GlassesEvent, GlassesPoll, GlassesRun, GlassesView } from './api'
import { deviceLine, elapsedMs, endPressed, glassesChip, GlassesMirror, LOST_AFTER_MS, NEW_TRACK, REVIEW_LATE_MS, startState, trackLive, type LiveTrack } from './glasses-state'
import { startProblem } from './glasses-start'
import { ApiError } from './api'

const device = { device_id: 'rk-1', agent_version: '0.7.0', settings_support: true, battery: 78 }
const view = (o: Partial<GlassesView> = {}): GlassesView => ({ link: 'connected', connected: true, device, seen_at: null, run: null, ...o })
const run = (o: Partial<GlassesRun> = {}): GlassesRun => ({ talk_id: 'talk-a', session_id: 's-1', state: 'live', started_at: '2026-12-18T18:00:00.000Z', ...o })
const poll = (o: Partial<GlassesPoll> = {}): GlassesPoll => ({ ...view(), session_id: null, events: [], next: 0, review_ready: false, ...o })

describe('Start tab: what GET /glasses means', () => {
  it('connected glasses → Start on the glasses, with battery and agent version', () => {
    expect(startState(view(), 'talk-a')).toEqual({ kind: 'ready', device, oldBuild: false })
    expect(deviceLine(device)).toBe('78 % · agent 0.7.0')
    expect(deviceLine({ device_id: 'x', agent_version: '0.6' })).toBe('agent 0.6')
  })
  it('an old glasses build (no settings support) is flagged; an unknown one is not', () => {
    expect(startState(view({ device: { ...device, settings_support: false } }), 'talk-a')).toMatchObject({ kind: 'ready', oldBuild: true })
    expect(startState(view({ device: { device_id: 'x', agent_version: '0.6' } }), 'talk-a')).toMatchObject({ kind: 'ready', oldBuild: false })
  })
  it('not connected, cue server unreachable or not set, laptop offline', () => {
    expect(startState(view({ connected: false, device: null }), 'talk-a')).toEqual({ kind: 'not_connected' })
    expect(startState(view({ link: 'offline' }), 'talk-a')).toEqual({ kind: 'server_offline', configured: true })
    expect(startState(view({ link: 'off' }), 'talk-a')).toEqual({ kind: 'server_offline', configured: false })
    expect(startState(null, 'talk-a')).toEqual({ kind: 'laptop_offline' })
  })
  it('a running pitch wins: this talk → Live, another talk → busy; a finished one doesn’t block', () => {
    expect(startState(view({ run: run(), link: 'offline' }), 'talk-a')).toMatchObject({ kind: 'running' })
    expect(startState(view({ run: run({ state: 'starting' }) }), 'talk-b')).toMatchObject({ kind: 'busy' })
    expect(startState(view({ run: run({ state: 'ended' }) }), 'talk-a')).toMatchObject({ kind: 'ready' })
  })
  it('the pitches-list chip', () => {
    expect(glassesChip(view())).toEqual({ text: 'Glasses ready · 78 %', ok: true })
    expect(glassesChip(view({ connected: false }))).toEqual({ text: 'Glasses not connected', ok: false })
    expect(glassesChip(view({ link: 'offline' })).text).toBe('Cue server unreachable')
    expect(glassesChip(null).text).toBe('Laptop offline')
  })
  it('a refused Start in words', () => {
    expect(startProblem(new ApiError(409, 'x', { code: 'no_glasses' }))).toMatch(/aren’t connected/)
    expect(startProblem(new ApiError(409, 'x', { code: 'busy' }))).toMatch(/already running/)
    expect(startProblem(new ApiError(503, 'x', { code: 'offline' }))).toMatch(/Cue server unreachable/)
  })
})

describe('glasses live screen: poll → state', () => {
  const step = (t: LiveTrack, p: GlassesPoll, now: number) => trackLive(t, p, 'talk-a', now)

  it('starting, then the 10 s error from the laptop', () => {
    expect(step(NEW_TRACK, poll({ run: run({ state: 'starting' }) }), 0).screen).toEqual({ kind: 'starting' })
    expect(step(NEW_TRACK, poll({ run: run({ state: 'idle', error: 'Glasses didn’t start. Is Subtext open?' }) }), 10_000).screen).toEqual({ kind: 'start_failed', error: 'Glasses didn’t start. Is Subtext open?' })
    expect(step(NEW_TRACK, poll({ run: run({ state: 'starting', error: 'x' }) }), 0).screen.kind).toBe('start_failed')
  })
  it('a failed start isn’t a pitch to wait a review for', () => {
    let t = step(NEW_TRACK, poll({ run: run({ state: 'starting' }) }), 0).track
    t = step(t, poll({ run: null }), 11_000).track
    expect(step(t, poll({ run: null }), 12_000).screen).toEqual({ kind: 'idle' })
  })
  it('live; the glasses drop: reconnecting, then lost after 60 s; back again: ok', () => {
    let r = step(NEW_TRACK, poll({ run: run() }), 0)
    expect(r.screen).toEqual({ kind: 'live', glasses: 'ok', server: true })
    r = step(r.track, poll({ run: run(), connected: false }), 1000)
    expect(r.screen).toMatchObject({ glasses: 'reconnecting' })
    r = step(r.track, poll({ run: run(), connected: false }), 1000 + LOST_AFTER_MS - 1)
    expect(r.screen).toMatchObject({ glasses: 'reconnecting' })
    r = step(r.track, poll({ run: run(), connected: false }), 1000 + LOST_AFTER_MS)
    expect(r.screen).toMatchObject({ glasses: 'lost' })
    r = step(r.track, poll({ run: run() }), 70_000)
    expect(r.screen).toMatchObject({ glasses: 'ok' })
    expect(step(r.track, poll({ run: run(), link: 'offline' }), 71_000).screen).toMatchObject({ server: false })
  })
  it('End: building the review, then the review; it opens the session’s review', () => {
    let t = step(NEW_TRACK, poll({ run: run() }), 0).track
    t = endPressed(t, 5000)
    let r = step(t, poll({ run: run() }), 5100) // the laptop hasn't seen End yet: still live
    expect(r.screen.kind).toBe('live')
    r = step(endPressed(r.track, 5200), poll({ run: run({ state: 'ending' }) }), 5600)
    expect(r.screen).toEqual({ kind: 'ending' })
    r = step(r.track, poll({ run: run({ state: 'ended' }), session_id: 's-1', review_ready: true }), 9000)
    expect(r.screen).toEqual({ kind: 'review', sessionId: 's-1' })
  })
  it('no review 30 s after End → "Review not ready"; the run going idle keeps waiting', () => {
    let r = step(NEW_TRACK, poll({ run: run() }), 0)
    r = step(r.track, poll({ run: run({ state: 'ending' }) }), 10_000)
    r = step(r.track, poll({ run: null }), 10_000 + REVIEW_LATE_MS - 1)
    expect(r.screen).toEqual({ kind: 'ending' })
    r = step(r.track, poll({ run: null }), 10_000 + REVIEW_LATE_MS)
    expect(r.screen).toEqual({ kind: 'review_late' })
    // "Check again" restarts the wait.
    expect(step({ ...r.track, endingSince: 50_000 }, poll({ run: null }), 50_100).screen).toEqual({ kind: 'ending' })
  })
  it('opened after the pitch: the review if it’s there, else nothing running', () => {
    expect(step(NEW_TRACK, poll({ run: run({ state: 'ended' }), session_id: 's-1', review_ready: true }), 0).screen).toEqual({ kind: 'review', sessionId: 's-1' })
    expect(step(NEW_TRACK, poll({ run: null }), 0).screen).toEqual({ kind: 'idle' })
  })
  it('another talk’s run isn’t this screen’s', () => {
    expect(step(NEW_TRACK, poll({ run: run({ talk_id: 'talk-b' }) }), 0).screen).toEqual({ kind: 'idle' })
  })
  it('the clock counts from the run’s start', () => {
    expect(elapsedMs(run(), Date.parse('2026-12-18T18:01:05.000Z'))).toBe(65_000)
    expect(elapsedMs(null, 5)).toBe(0)
  })
})

describe('the lens mirror', () => {
  let seq = 0
  const ev = (msg: Record<string, unknown>, at = 1000): GlassesEvent => ({ seq: ++seq, at, msg: { v: 0, msg_id: `m${seq}`, session_id: 's-1', ...msg } })
  const cue = (id: string, text: string, turn = 1) => ev({ type: 'cue_show', cue_id: id, kind: 'next', label: 'NEXT · SLIDE 4', text, sources: [], turn_id: turn, recipient_presenter_id: 'p-a', priority: 5 })
  const pause = (id: string, turn = 1) => ev({ type: 'pause_start', pause_id: id, at_ms: 2000, turn_id: turn })
  const livePoll = (events: GlassesEvent[], o: Partial<GlassesPoll> = {}) => poll({ run: run(), session_id: 's-1', events, next: events.at(-1)?.seq ?? 0, ...o })

  it('shows a cue at a pause, like the lens; the cursor advances', () => {
    seq = 0
    const m = new GlassesMirror(presetSettings('standard'))
    expect(m.apply(livePoll([cue('c1', 'Traction · 1,200 orders')]), 1000)).toBe(true)
    expect(m.view().cue).toBeNull() // held until a pause
    m.apply(livePoll([pause('pz1')], { next: 2 }), 2000)
    expect(m.view()).toMatchObject({ label: 'NEXT · SLIDE 4', cue: 'Traction · 1,200 orders' })
    expect(m.since).toBe(2)
    // A replayed event (same seq) changes nothing.
    m.apply(livePoll([{ seq: 2, at: 1, msg: { type: 'cue_clear', session_id: 's-1', cue_id: 'c1', reason: 'spoken' } }], { next: 2 }), 2100)
    expect(m.view().cue).toBe('Traction · 1,200 orders')
  })
  it('the steady next line shows at once, gives way to a cue, and comes back after it', () => {
    seq = 0
    const m = new GlassesMirror(presetSettings('calm')) // auto-hide 5 s
    const line = (id: string, text: string | null) => ev({ type: 'next_line', line_id: id, label: 'NEXT · SLIDE 1', text, sources: [] })
    m.apply(livePoll([line('l-1', 'Problem · lost place')]), 1000)
    expect(m.view()).toMatchObject({ label: 'NEXT · SLIDE 1', cue: 'Problem · lost place' })
    m.apply(livePoll([cue('c1', 'First customer · $30/month'), pause('pz1')], { next: seq }), 2000)
    expect(m.view().cue).toBe('First customer · $30/month')
    m.tick(7000) // auto-hide takes the cue: the line, not a blank lens
    expect(m.view().cue).toBe('Problem · lost place')
    m.hide(7100) // Hide takes the line down until the next point
    expect(m.view().cue).toBeNull()
    m.apply(livePoll([line('l-2', 'How it works · glasses listen')], { next: seq }), 8000)
    expect(m.view().cue).toBe('How it works · glasses listen')
    m.apply(livePoll([line('l-3', null)], { next: seq }), 9000)
    expect(m.view().cue).toBeNull()
  })
  it('Hide and Show apply locally; cue_clear removes it', () => {
    seq = 0
    const m = new GlassesMirror(presetSettings('standard'))
    m.apply(livePoll([cue('c1', 'Ask · two intros'), pause('pz1')]), 2000)
    m.hide(2100)
    expect(m.view().cue).toBeNull()
    m.show(2200)
    expect(m.view().cue).toBe('Ask · two intros')
    m.apply(livePoll([ev({ type: 'cue_clear', cue_id: 'c1', reason: 'spoken' })]), 2300)
    expect(m.view().cue).toBeNull()
  })
  it('auto-hides after lens.auto_hide_s, as the glasses do', () => {
    seq = 0
    const m = new GlassesMirror(presetSettings('calm')) // 5 s
    m.apply(livePoll([cue('c1', 'Pricing · $30 a month'), pause('pz1')]), 10_000)
    m.tick(14_999)
    expect(m.view().cue).toBe('Pricing · $30 a month')
    m.tick(15_000)
    expect(m.view().cue).toBeNull()
  })
  it('Show after auto-hide brings the same cue back once, and never an older cue over a newer one', () => {
    seq = 0
    const m = new GlassesMirror(presetSettings('calm')) // 5 s
    m.apply(livePoll([cue('c1', 'A · first'), pause('pz1')]), 10_000)
    m.tick(15_000)
    expect(m.view().cue).toBeNull()
    m.show(15_100) // the glasses reveal the auto-hidden cue and keep it up
    expect(m.view().cue).toBe('A · first')
    m.tick(30_000)
    expect(m.view().cue).toBe('A · first')
    // A newer cue replaces it; Show then has nothing to bring back and B stays (the model is untouched).
    m.apply(livePoll([ev({ type: 'cue_clear', cue_id: 'c1', reason: 'superseded' }), cue('c2', 'B · second'), pause('pz2')], { next: seq }), 31_000)
    expect(m.view().cue).toBe('B · second')
    m.show(31_100)
    expect(m.view().cue).toBe('B · second')
    m.hide(31_200)
    expect(m.view().cue).toBeNull()
    m.show(31_300)
    expect(m.view().cue).toBe('B · second')
  })
  it('a new session resets it and asks to read from the start; so does a restarted buffer', () => {
    seq = 0
    const m = new GlassesMirror(presetSettings('standard'))
    m.apply(livePoll([cue('c1', 'One'), pause('pz1')]), 1000)
    expect(m.since).toBe(2)
    const other = poll({ run: run({ session_id: 's-2' }), session_id: 's-2', events: [], next: 9 })
    expect(m.apply(other, 2000)).toBe(false)
    expect(m.sessionId).toBe('s-2')
    expect(m.since).toBe(0)
    expect(m.view().cue).toBeNull()
    expect(m.apply({ ...other, next: 3 }, 2100)).toBe(true)
    expect(m.apply({ ...other, next: 1 }, 2200)).toBe(false) // the laptop restarted: next went backwards
    expect(m.since).toBe(0)
  })
  it('the glasses socket gone → the mirror says Reconnecting; End → Ended', () => {
    seq = 0
    const m = new GlassesMirror(presetSettings('standard'))
    m.apply(livePoll([ev({ type: 'transcript_update', utterance_id: 'u1', text: 'hi', final: true, start_ms: 0, end_ms: 500, speaker: 'wearer', turn_id: 1 })], { connected: false }), 1000)
    expect(m.view().status).toBe('Reconnecting')
    m.apply(livePoll([], { run: run({ state: 'ending' }), next: 1 }), 2000)
    expect(m.view().status).toBe('Ended · review on phone')
  })
})
