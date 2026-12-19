// The steady next line (settings cues.next_line 'always', Dec 19): one line that follows the speaker
// point by point, sent as next_line, instead of a NEXT cue only when they stall.
import { describe, expect, it } from 'vitest'
import { fileURLToPath } from 'node:url'
import { DEFAULT_SETTINGS, validateMessage, type NextLine } from '../src/contract'
import { allPoints } from '../src/prep/model'
import { loadScript, runReplay, type ReplayResult } from '../src/replay/run'

const script = (name: string) => loadScript(fileURLToPath(new URL(`../fixtures/runs/${name}.json`, import.meta.url)))
const allOn = Object.fromEntries(Object.keys(DEFAULT_SETTINGS.cues.types).map(t => [t, true]))
const settings = (next_line: 'pause' | 'always') => ({ cues: { wait_ms: 1000, min_gap_s: 0, next_line, types: allOn }, lens: { auto_hide_s: 0 } })
const lines = (r: ReplayResult) => r.out.filter(o => o.msg.type === 'next_line') as Array<{ t_ms: number; msg: NextLine }>
const mainCues = (r: ReplayResult) => r.session.cueHistory.filter(c => c.slot === 'main' && c.shown_pause)

describe('next line: always', () => {
  it('puts the first point up at Start, then moves on as each point is made', async () => {
    const r = await runReplay(script('run-a'), { settings: settings('always') })
    const sent = lines(r)
    expect(sent.length).toBeGreaterThan(1)
    // Up before a word was said.
    expect(sent[0].t_ms).toBeLessThan(500)
    expect(sent[0].msg.text).toBeTruthy()
    expect(sent[0].msg.label).toMatch(/^NEXT/)
    // Each change is a later point of the outline, never an earlier one.
    const order = new Map(allPoints(r.session.preparedNow).map(p => [p.point_id, p.order]))
    const points = sent.map(l => l.msg.point_id).filter((id): id is string => !!id)
    for (let i = 1; i < points.length; i++) expect(order.get(points[i])!).toBeGreaterThan(order.get(points[i - 1])!)
    // A new point gets a new line_id; nothing is sent twice for the same line.
    expect(new Set(sent.map(l => l.msg.line_id)).size).toBe(sent.length)
    for (const { msg } of r.out) expect(validateMessage(msg).ok).toBe(true)
  })

  it('no NEXT cue at a pause (the line already says it); answers and checks still take over', async () => {
    const steady = await runReplay(script('run-a'), { settings: settings('always') })
    const paused = await runReplay(script('run-a'), { settings: settings('pause') })
    expect(mainCues(paused).some(c => c.label.startsWith('NEXT'))).toBe(true)
    expect(mainCues(steady).some(c => c.label.startsWith('NEXT'))).toBe(false)
    expect(mainCues(steady).some(c => c.label.startsWith('ANSWER'))).toBe(true)
  })

  it('reattaching gets the line that is up now', async () => {
    const r = await runReplay(script('run-a'), { settings: settings('always') })
    const last = lines(r).at(-1)!.msg
    expect(r.session.currentLine).toEqual(last.text === null ? null : last)
  })
})

describe('next line from a script', () => {
  it('shows the speaker’s own sentence, follows them off-script, and passes a skipped paragraph', async () => {
    const r = await runReplay(script('script-offscript'), { settings: settings('always') })
    const sent = lines(r).map(l => l.msg)
    // Said in their own words each time; para 4 and 5 are never said, para 6 is.
    expect(sent.map(l => l.label)).toEqual(['SCRIPT · PARA 1', 'SCRIPT · PARA 2', 'SCRIPT · PARA 3', 'SCRIPT · PARA 4', 'SCRIPT · PARA 7', ''])
    expect(sent[0].text).toBe('We help speakers keep their place when a question changes the order.')
    expect(sent[3].text).toBe('The speaker decides how to say the rest.')
    expect(sent.at(-1)!.text).toBeNull()
    for (const l of sent) if (l.text) expect(l.text.length).toBeLessThanOrEqual(90)
  })

  it('a deck point with a script sentence uses the sentence', async () => {
    const r = await runReplay(script('run-c'), { settings: settings('always') })
    const scripted = lines(r).map(l => l.msg).find(l => l.label.startsWith('SCRIPT'))
    expect(scripted?.text).toBe('We now have 30 paying customers this month.')
  })
})

describe('next line: pause (the default)', () => {
  it('sends no next_line at all, with settings or without', async () => {
    expect(lines(await runReplay(script('run-a'), { settings: settings('pause') }))).toEqual([])
    expect(lines(await runReplay(script('run-a')))).toEqual([])
    expect(DEFAULT_SETTINGS.cues.next_line).toBe('pause')
  })
})

describe('older glasses packages and the next line (Dec 19)', () => {
  it('only rokid-1.3.0 and later draw it', async () => {
    const { drawsNextLine } = await import('../src/server')
    expect(drawsNextLine('rokid-1.2.0')).toBe(false)
    expect(drawsNextLine('rokid-1.0.15')).toBe(false)
    expect(drawsNextLine('rokid-1.3.0')).toBe(true)
    expect(drawsNextLine('rokid-1.3.1')).toBe(true)
    expect(drawsNextLine('rokid-2.0.0')).toBe(true)
    expect(drawsNextLine('g2-0.4.0')).toBe(true)
    expect(drawsNextLine(undefined)).toBe(true)
  })
})

describe('Dec 19: the line keeps pace with the speaker', () => {
  it('moves on from the words heard so far, before the recognizer closes the sentence', async () => {
    const s = script('run-a')
    const r = await runReplay(s, { settings: settings('always') })
    const sent = lines(r).slice(1).map(l => l.t_ms)
    const mid = sent.filter(t => s.lines.some(l => !l.speaker && t > (l.at + 0.3) * 1000 && t < (l.at + l.dur) * 1000))
    expect(mid.length).toBeGreaterThan(0)
  })
})
