import { describe, expect, it } from 'vitest'
import { fileURLToPath } from 'node:url'
import type { AdhvikToAbhi } from '../src/contract'
import { validateMessage } from '../src/contract'
import { loadScript, runReplay, type ReplayResult } from '../src/replay/run'
import { ScriptedTranscriber } from '../src/live/transcriber'
import { buildReview } from '../src/review/review'
import type { Prepared } from '../src/prep/model'

const run = (name: string) => runReplay(loadScript(fileURLToPath(new URL(`../fixtures/runs/${name}.json`, import.meta.url))))
const of = <T extends AdhvikToAbhi['type']>(r: ReplayResult, type: T) => r.out.filter(o => o.msg.type === type) as Array<{ t_ms: number; msg: Extract<AdhvikToAbhi, { type: T }> }>

/** What the lens would show at each pause: the newest main cue shown for that pause or held before it. */
function lensAtPauses(r: ReplayResult): Array<string | null> {
  return r.session.pauses.map(p => {
    const cue = r.session.cueHistory.find(c => c.slot === 'main' && c.shown_pause === p.pause_id)
    return cue ? cue.text : null
  })
}

describe('contract hygiene', () => {
  it('every message is valid, msg_ids are unique and pauses alternate', async () => {
    for (const name of ['run-a', 'run-b', 'run-c', 'integration-check', 'breath-and-mic']) {
      const r = await run(name)
      for (const { msg } of r.out) expect(validateMessage(msg), `${name} ${msg.type}`).toMatchObject({ ok: true })
      const ids = r.out.map(o => o.msg.msg_id)
      expect(new Set(ids).size).toBe(ids.length)
      const seq = r.out.filter(o => o.msg.type === 'pause_start' || o.msg.type === 'pause_end').map(o => o.msg.type)
      seq.forEach((t, i) => expect(t).toBe(i % 2 === 0 ? 'pause_start' : 'pause_end'))
    }
  })
})

describe('one-second pause rule (PRD p.10)', () => {
  it('0.8 s breath: no pause; 1.2 s: exactly one; a dead mic is never a pause', async () => {
    const r = await run('breath-and-mic')
    const starts = of(r, 'pause_start').map(o => o.msg.at_ms)
    expect(starts).toEqual([6000, 15500])
    expect(r.review.gaps).toEqual([{ from_ms: 8500, to_ms: 11000, reason: 'frame_jump' }])
  })
})

describe('the interruption experiment (PRD p.25)', () => {
  it('Run A: the answer covers pricing, then the speaker is sent back to the workflow', async () => {
    const r = await run('run-a')
    const lens = lensAtPauses(r)
    // Dec 19: the answer to the judge's question shows at once (its own pause), not at the next one.
    const ans = r.session.cueHistory.find(c => c.text === 'First customer · $30/month · 48 hours')!
    expect(ans.shown_pause).toMatch(/^pz-now-/)
    expect(ans.cleared?.reason).toBe('spoken')
    const back = r.session.cueHistory.find(c => c.label.startsWith('BACK TO'))!
    expect(back.text).toBe('How it works · glasses listen')
    expect(r.review.review.answered_questions).toHaveLength(1)
    expect(lens.some(t => t?.includes('$30/month'))).toBe(false) // pricing never comes back at a later pause
  })

  it('Run B: a deferral is not an answer; customer proof stays outstanding and returns later', async () => {
    const r = await run('run-b')
    const answer = r.session.cueHistory.find(c => c.label.startsWith('ANSWER'))!
    expect(answer.cleared?.reason).toBe('stale')
    const later = r.session.cueHistory.find(c => c.label.startsWith('YOUR ANSWER'))!
    expect(later.text).toContain('$30/month')
    expect(later.shown_pause).toBeDefined()
    expect(later.cleared?.reason).toBe('spoken')
  })

  it('A and B get different advice at the same point in the talk', async () => {
    const [a, b] = await Promise.all([run('run-a'), run('run-b')])
    // Pause after the teammate-note sentence (5th pause in both runs)
    expect(lensAtPauses(a)[4]).toBeNull()
    // B's deferred answer: shown at once when the question came (Dec 19), not held to this pause.
    expect(b.session.cueHistory.some(c => c.text === 'First customer · $30/month · 48 hours' && c.shown_pause?.startsWith('pz-now-'))).toBe(true)
  })

  it('Run C: a different figure is kept as said and the deck value is offered separately', async () => {
    const r = await run('run-c')
    const heard = of(r, 'transcript_update').filter(o => o.msg.final).map(o => o.msg.text)
    expect(heard).toContain('We charge thirty per year.')
    const check = r.session.cueHistory.find(c => c.kind === 'contradiction')!
    expect(check.text).toBe('Deck says $30/month, not 30 per year')
    expect(check.shown_pause).toBeDefined()
    expect(check.cleared?.reason).toBe('spoken')
    expect(r.review.review.missed_points.some(m => m.kind === 'wrong' && /30/.test(m.said ?? ''))).toBe(true)
  })
})

describe('AI timeout (PRD p.22)', () => {
  it('cues continue from exact words, the degraded state is sent, and it clears when AI answers again', async () => {
    let calls = 0
    // The first three matcher calls fail (a timeout returns no result), then it answers.
    const flaky = async () => (++calls <= 3 ? null : { covered_point_ids: [], covered_detail_ids: [], question_point_ids: [] })
    const r = await runReplay(loadScript(fileURLToPath(new URL('../fixtures/runs/run-a.json', import.meta.url))), { semantic: flaky })
    const statuses = of(r, 'service_status').map(o => o.msg.state)
    expect(statuses).toContain('degraded')
    expect(statuses.at(-1)).toBe('ok')
    const degraded = of(r, 'service_status').find(o => o.msg.state === 'degraded')!
    expect(degraded.msg.reason).toMatch(/AI matching unavailable/)
    // Cues kept coming while it was degraded: the price answer still showed at the question's pause.
    expect(r.session.cueHistory.some(c => c.text === 'First customer · $30/month · 48 hours' && c.shown_pause)).toBe(true)
  })
})

describe('T14: a teammate takes over from Telegram', () => {
  it('section timing moves to their section; without a presenter ID, to the next one that isn’t the wearer’s', async () => {
    const base = loadScript(fileURLToPath(new URL('../fixtures/runs/run-a.json', import.meta.url)))
    const named = await runReplay({ ...base, events: [{ at: 6, handoff: { name: 'Adhvik', presenter_id: 'p-adhvik' } }] })
    const ask = (named.session as unknown as { prepared: Prepared }).prepared.sections.find(x => x.presenter_id === 'p-adhvik')!
    expect(named.session.handoffs).toEqual([{ name: 'Adhvik', at_ms: expect.any(Number), section_id: ask.section_id }])
    expect(named.session.log.some(l => l.includes(`[handoff] Adhvik is taking over at "${ask.title}"`))).toBe(true)
    const unnamed = await runReplay({ ...base, events: [{ at: 6, handoff: { name: 'Sam' } }] })
    expect(unnamed.session.handoffs[0].section_id).toBe(ask.section_id) // the only section not the wearer's
    for (const { msg } of named.out) expect(validateMessage(msg).ok).toBe(true)
  })
})

describe('a dropped socket that comes back with all its audio', () => {
  it('is not reported as missing audio; a drop with nothing after it, or a real hole, is', async () => {
    const r = await run('run-a')
    const s = r.session
    const prepared = (s as unknown as { prepared: Prepared }).prepared
    // What the server records when a socket closes: a broken capture at that moment, no length.
    s.gaps.push({ from_ms: 10_000, to_ms: 10_000, reason: 'socket_closed' }) // audio continued after: nothing missing
    s.gaps.push({ from_ms: 20_000, to_ms: 22_000, reason: 'socket_closed' }) // a real hole
    s.gaps.push({ from_ms: s.audioMs, to_ms: s.audioMs, reason: 'socket_closed' }) // closed for good: nothing came after
    const gaps = buildReview(s, prepared).gaps.filter(g => g.reason === 'socket_closed').map(g => [g.from_ms, g.to_ms])
    expect(gaps).toEqual([
      [20_000, 22_000],
      [s.audioMs, s.audioMs],
    ])
  })
})

describe('integration check from both briefs', () => {
  it('cue at the pause, cleared by "two days", teammate note cleared when said', async () => {
    const r = await run('integration-check')
    const first = r.session.cueHistory[0]
    expect(first.text).toBe('First customer · 48 hours')
    expect(first.shown_pause).toBe('pz-1')
    expect(first.cleared).toMatchObject({ reason: 'spoken', utterance_id: 'u-2' })
    expect(of(r, 'note_spoken').map(o => o.msg.note_id)).toEqual(['tg-881'])
    // A pause_start goes out even when there is no AI cue for it
    expect(of(r, 'pause_start').length).toBeGreaterThanOrEqual(2)
    // Taps are UI feedback only: nothing was marked spoken by them
    expect(r.out.filter(o => o.msg.type === 'cue_clear' && o.t_ms >= 4300 && o.t_ms < 5000)).toHaveLength(0)
  })

  it('ending twice returns the same review', async () => {
    const r = await run('integration-check')
    const again = await r.session.end()
    expect(again.msg_id).toBe(r.review.msg_id)
    expect(r.review.transcript.map(t => t.text)).toEqual(['We signed our first customer in', 'two days.', 'and they renewed for a full year', "We're also running a pilot with two clinics"])
  })
})

describe('the recognizer finalizes after the pause (seen on real audio)', () => {
  it('acts on the stable words at the pause and does not double-count the late final', async () => {
    const script = loadScript(fileURLToPath(new URL('../fixtures/runs/integration-check.json', import.meta.url)))
    const lines = script.lines.map(l => ({ start_ms: l.at * 1000, end_ms: (l.at + l.dur) * 1000, text: l.text, speaker: l.speaker ?? ('wearer' as const) }))
    const r = await runReplay(script, { transcriber: new ScriptedTranscriber(lines, { finalLagMs: 1500, partialEveryMs: 300 }) })
    const first = r.session.cueHistory[0]
    expect(first.text).toBe('First customer · 48 hours')
    expect(first.shown_pause).toBe('pz-1')
    expect(first.cleared?.reason).toBe('spoken')
    expect(r.session.log.some(l => l.includes('(settled at pause)'))).toBe(true)
    expect(of(r, 'note_spoken')).toHaveLength(1)
    for (const { msg } of r.out) expect(validateMessage(msg).ok).toBe(true)
  })
})
