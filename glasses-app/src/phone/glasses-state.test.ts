import { describe, expect, it } from 'vitest'
import { presetSettings } from '../contract/settings'
import type { GlassesEvent, GlassesPoll, GlassesRun, GlassesView } from './api'
import { AI_WAIT_MS, clockRowText, deviceLine, elapsedMs, endPressed, glassesChip, GlassesMirror, LOST_AFTER_MS, NEW_TRACK, questionCard, REVIEW_LATE_MS, startState, trackLive, type LiveTrack } from './glasses-state'
import { clock } from './live'
import { lensTimer, linesFor } from './lens-settings'
import { withValue } from './settings-model'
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

describe('the pitch clock and questions on the live screen (Dec 19)', () => {
  let seq = 0
  const ev = (msg: Record<string, unknown>, at = 1000): GlassesEvent => ({ seq: ++seq, at, msg: { v: 0, msg_id: `m${seq}`, session_id: 's-1', ...msg } })
  const livePoll = (events: GlassesEvent[], o: Partial<GlassesPoll> = {}) => poll({ run: run(), session_id: 's-1', events, next: events.at(-1)?.seq ?? 0, ...o })
  const sessionClock = (elapsed_ms: number, at: number, o: Record<string, unknown> = {}) => ev({ type: 'session_clock', elapsed_ms, time_limit_s: 300, phase: 'talk', ...o }, at)
  const asked = (id: string, text: string, at: number, o: Record<string, unknown> = {}) =>
    ev({ type: 'question_asked', question_id: id, text, asked_ms: 200_000, speaker: 'other', answer: null, answer_source: null, forward: false, ...o }, at)
  const std = presetSettings('standard')

  it('no clock until speech-service sends one; then it ticks on from when it arrived', () => {
    seq = 0
    const m = new GlassesMirror(std)
    m.apply(livePoll([]), 1000)
    expect(m.clock(1000)).toBeNull()
    m.apply(livePoll([sessionClock(100_000, 10_000)]), 10_200)
    expect(m.clock(18_000)).toEqual({ elapsedMs: 108_000, limitS: 300, phase: 'talk', phaseStartedMs: undefined })
    expect(lensTimer(m.clock(18_000), std)?.text).toBe('3:12')
    // A resync replaces it (a reattached page reads the latest of several).
    m.apply(livePoll([sessionClock(130_000, 40_000), sessionClock(160_000, 70_000)], { next: seq }), 70_100)
    expect(m.clock(71_000)?.elapsedMs).toBe(161_000)
  })
  it('over the limit: "+0:12" on the lens, "00:12 over" on the phone', () => {
    seq = 0
    const m = new GlassesMirror(std)
    m.apply(livePoll([sessionClock(312_000, 5000)]), 5000)
    const c = m.clock(5000)!
    expect(lensTimer(c, std)).toEqual({ text: '+0:12', over: true })
    expect(clockRowText(c, clock)).toEqual({ big: '05:12', sub: '00:12 over', over: true })
    expect(clockRowText({ ...c, elapsedMs: 108_000 }, clock)).toEqual({ big: '01:48', sub: '03:12 left', over: false })
    expect(clockRowText({ ...c, limitS: null }, clock)).toEqual({ big: '05:12', sub: 'No time limit', over: false })
  })
  it('the over-time reminder sits on the status line even with “only problems”', () => {
    seq = 0
    const m = new GlassesMirror(std)
    const time = ev({ type: 'cue_show', cue_id: 'c-over-1', kind: 'timing', label: 'TIME', text: 'Over 0:30 · wrap up', sources: [], turn_id: 3, recipient_presenter_id: 'p-a', priority: 3 })
    m.apply(livePoll([time, ev({ type: 'pause_start', pause_id: 'pz', at_ms: 2000, turn_id: 3 })]), 1000)
    expect(std.lens.status_line).toBe('problems')
    expect(linesFor(m.view(), std).status).toBe('Over 0:30 · wrap up')
  })
  it('Q&A: the lens counts the questions, the phone says how long the pitch took', () => {
    seq = 0
    const m = new GlassesMirror(std)
    m.apply(livePoll([sessionClock(345_000, 2000, { phase: 'qa', phase_started_ms: 300_000 })]), 2000)
    const c = m.clock(2000)!
    expect(lensTimer(c, std)?.text).toBe('Q&A 0:45')
    expect(lensTimer(c, withValue(std, 'lens.timer', 'off'))).toBeNull()
    expect(clockRowText(c, clock)).toEqual({ big: '00:45', sub: 'Q&A · pitch took 05:00', over: false })
  })
  it('the clock stops at End, where it had got to; a new session forgets it', () => {
    seq = 0
    const m = new GlassesMirror(std)
    m.apply(livePoll([sessionClock(60_000, 1000)]), 1000)
    m.apply(livePoll([], { run: run({ state: 'ending' }), next: seq }), 5000)
    // Not back at the last resync (60 s): 4 s ran on before End.
    expect(m.clock(9000)?.elapsedMs).toBe(64_000)
    m.apply(livePoll([], { run: run({ state: 'ended' }), next: seq }), 12_000)
    expect(m.clock(20_000)?.elapsedMs).toBe(64_000)
    m.apply(poll({ run: run({ session_id: 's-2' }), session_id: 's-2', events: [], next: 0 }), 10_000)
    expect(m.clock(10_000)).toBeNull()
  })
  it('Q&A without a start time counts from that clock message, as the glasses do', () => {
    seq = 0
    const m = new GlassesMirror(std)
    m.apply(livePoll([sessionClock(320_000, 2000, { phase: 'qa' })]), 2000)
    expect(lensTimer(m.clock(2000), std)?.text).toBe('Q&A 0:00')
    expect(lensTimer(m.clock(47_000), std)?.text).toBe('Q&A 0:45')
    expect(clockRowText(m.clock(47_000)!, clock)).toEqual({ big: '00:45', sub: 'Q&A · pitch took 05:20', over: false })
    // A talk clock has no Q&A start.
    m.apply(livePoll([sessionClock(10_000, 50_000)], { next: seq }), 50_000)
    expect(m.clock(50_000)?.phaseStartedMs).toBeUndefined()
  })
  it('ignores a malformed clock', () => {
    seq = 0
    const m = new GlassesMirror(std)
    m.apply(livePoll([ev({ type: 'session_clock', elapsed_ms: 'soon', phase: 'talk' }), ev({ type: 'session_clock', elapsed_ms: 5, phase: 'later' })]), 1000)
    expect(m.clock(1000)).toBeNull()
  })

  it('a question with a keyword answer: shown at once, from your materials', () => {
    seq = 0
    const m = new GlassesMirror(std)
    m.apply(livePoll([asked('q1', 'How many come back to order again?', 1000, { answer: 'Repeat orders · 41% within 7 days', answer_source: 'materials' })]), 1000)
    const q = m.question()!
    expect(q).toMatchObject({ id: 'q1', text: 'How many come back to order again?', answer: 'Repeat orders · 41% within 7 days', updates: 1 })
    expect(questionCard(q, std, 1000)).toEqual({ answer: 'Repeat orders · 41% within 7 days', note: 'From your materials', tone: 'ok' })
  })
  it('no keyword answer: “Finding an answer…” until the AI copy arrives, which updates it in place', () => {
    seq = 0
    const m = new GlassesMirror(std)
    m.apply(livePoll([asked('q1', 'What does a new customer cost you?', 1000)]), 1000)
    expect(questionCard(m.question()!, std, 2000)).toMatchObject({ answer: null, note: 'Finding an answer…', tone: 'wait' })
    m.apply(livePoll([asked('q1', 'What does a new customer cost you?', 4000, { answer: 'About $6 a customer, from campus flyers', answer_source: 'ai' })], { next: seq }), 4000)
    const q = m.question()!
    expect(q).toMatchObject({ id: 'q1', updates: 2, firstAt: 1000 })
    expect(questionCard(q, std, 4000)).toEqual({ answer: 'About $6 a customer, from campus flyers', note: 'Written by AI from your materials', tone: 'ok' })
  })
  it('nothing in the materials: sent to the team, or just said so', () => {
    seq = 0
    const m = new GlassesMirror(std)
    m.apply(livePoll([asked('q1', 'Who are your competitors?', 1000), asked('q1', 'Who are your competitors?', 5000, { forward: true })]), 5000)
    expect(questionCard(m.question()!, std, 5000)).toEqual({ answer: null, note: 'Not in your materials · sent to your team', tone: 'none' })
    // AI off: no second copy is coming, so there's nothing to wait for.
    const noAi = withValue(std, 'cues.answer_ai', false)
    const lone = { ...m.question()!, forward: false, updates: 1 }
    expect(questionCard(lone, noAi, 1100).note).toBe('Not in your materials')
    // AI on but no verdict in time: the service drops late answers, so stop waiting.
    expect(questionCard(lone, std, 1000 + AI_WAIT_MS).note).toBe('Not in your materials')
    // The AI said no and the team switch is off.
    expect(questionCard({ ...lone, updates: 2 }, std, 1100).note).toBe('Not in your materials')
  })
  it('the latest question wins; a re-sent older one keeps its place', () => {
    seq = 0
    const m = new GlassesMirror(std)
    m.apply(livePoll([asked('q1', 'First?', 1000), asked('q2', 'Second?', 3000), asked('q1', 'First?', 4000, { answer: 'Yes', answer_source: 'ai' })]), 4000)
    expect(m.question()?.id).toBe('q2')
    m.apply(livePoll([ev({ type: 'question_asked', question_id: 'q3' })], { next: seq }), 5000) // no text: ignored
    expect(m.question()?.id).toBe('q2')
  })
})
