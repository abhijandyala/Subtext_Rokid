// Per-pitch settings (contract §8c): how session_start.settings change the cue rules.
import { describe, expect, it } from 'vitest'
import { fileURLToPath } from 'node:url'
import { DEFAULT_SETTINGS, presetSettings, validateMessage } from '../src/contract'
import { sessionSettings, vadFor } from '../src/live/settings'
import { loadScript, runReplay, type ReplayResult, type ReplayScript } from '../src/replay/run'
import type { PrepMessage } from '../src/prep/talk-store'

const script = (name: string) => loadScript(fileURLToPath(new URL(`../fixtures/runs/${name}.json`, import.meta.url)))
const allOn = Object.fromEntries(Object.keys(DEFAULT_SETTINGS.cues.types).map(t => [t, true]))
/** Today's timing (1 s wait, no gap, no auto-hide) plus the given changes, so runs compare with the fixtures. */
const tuned = (o: { types?: Record<string, boolean>; min_gap_s?: number; auto_hide_s?: number; timing?: Record<string, unknown> } = {}) => ({
  cues: { wait_ms: 1000, min_gap_s: o.min_gap_s ?? 0, types: { ...allOn, ...o.types } },
  lens: { auto_hide_s: o.auto_hide_s ?? 0 },
  timing: o.timing ?? {},
})
const mainCues = (r: ReplayResult) => r.session.cueHistory.filter(c => c.slot === 'main' && c.shown_pause)
const statusCues = (r: ReplayResult) => r.session.cueHistory.filter(c => c.slot === 'status')
const valid = (r: ReplayResult) => {
  for (const { msg } of r.out) expect(validateMessage(msg).ok).toBe(true)
}

/** run-a with a time limit (and section budgets), plus a closing line so there's a pause near the end. */
function timed(limit: number, budgets?: Array<{ title: string; seconds: number }>): ReplayScript {
  const base = script('run-a')
  const upsert = { v: 0, type: 'talk_upsert', msg_id: 'fx-limit', talk_id: 'talk-demo', title: 'Demo pitch', time_limit_s: limit, ...(budgets ? { section_budgets: budgets } : {}), team: [{ presenter_id: 'p-abhi', name: 'Abhi', sections: ['problem', 'how it works', 'customer proof'] }, { presenter_id: 'p-adhvik', name: 'Adhvik', sections: ['the ask'] }], wearer_presenter_id: 'p-abhi' } as unknown as PrepMessage
  return { ...base, prep: [...(base.prep ?? []), upsert], lines: [...base.lines, { at: 35, dur: 2, text: 'And that is the end of our pitch.' }, { at: 41, dur: 1.5, text: 'Thank you all for listening.' }], end_at: 52 }
}

describe('mapping and clamping', () => {
  it('no settings means no change at all; anything else is normalized', () => {
    expect(sessionSettings(undefined)).toBeUndefined()
    expect(sessionSettings(null)).toBeUndefined()
    const d = sessionSettings({})!
    expect(d.settings).toEqual(DEFAULT_SETTINGS)
    expect(d.pause).toEqual({ thresholdMs: 500, onsetMs: 60, meaningfulSpeechMs: 400 }) // Dec 19: 0.5 s by default
    expect(d.cues).toMatchObject({ minGapMs: 6000, autoHideMs: 8000, nextLine: 'pause', timeCues: 'behind_or_end', warn60: false })
    const odd = sessionSettings({ cues: { wait_ms: 50, min_gap_s: -4, noise: 'stadium', types: { next: false, check: 'yes' } }, lens: { auto_hide_s: 999 }, timing: { time_cues: 'sometimes', warn_0: true } })!
    expect(odd.pause.thresholdMs).toBe(500)
    expect(sessionSettings({ cues: { wait_ms: 99_999 } })!.pause.thresholdMs).toBe(4000)
    expect(odd.cues.minGapMs).toBe(0)
    expect(odd.cues.autoHideMs).toBe(60_000)
    expect(odd.settings.cues.noise).toBe('normal')
    expect(odd.cues.types.next).toBe(false)
    expect(odd.cues.types.check).toBe(true) // not a boolean: the default
    expect(odd.cues.timeCues).toBe('behind_or_end')
    expect(odd.cues.warn0).toBe(true)
  })

  it('noise picks the VAD; presets carry through', () => {
    expect(vadFor('quiet')).toEqual({ minRms: 200, noiseRatio: 2.5 })
    expect(vadFor('normal')).toEqual({ minRms: 300, noiseRatio: 3 })
    expect(vadFor('noisy')).toEqual({ minRms: 600, noiseRatio: 4 })
    const calm = sessionSettings(presetSettings('calm'))!
    expect(calm.pause.thresholdMs).toBe(2000)
    expect(calm.cues).toMatchObject({ minGapMs: 10_000, autoHideMs: 5000, timeCues: 'end', warn30: true })
    expect(sessionSettings(presetSettings('coach'))!.cues.nextLine).toBe('always')
    expect(sessionSettings({ cues: { next_line: 'sometimes' } })!.cues.nextLine).toBe('pause')
    expect(Object.entries(calm.cues.types).filter(([, on]) => on).map(([t]) => t).sort()).toEqual(['answer', 'check', 'next', 'time'])
  })
})

describe('with settings that match today, nothing changes', () => {
  it('the same cues at the same pauses as a run without settings', async () => {
    for (const name of ['integration-check', 'run-a', 'run-b', 'run-c']) {
      const [plain, same] = await Promise.all([runReplay(script(name)), runReplay(script(name), { settings: tuned() })])
      const sig = (r: ReplayResult) => r.session.cueHistory.map(c => `${c.kind}|${c.text}|${c.shown_pause}|${c.cleared?.reason}`)
      expect(sig(same), name).toEqual(sig(plain))
    }
  })
})

describe('cue type switches', () => {
  it('FINISH off: the pause goes to the next allowed rule instead of staying blank', async () => {
    const r = await runReplay(script('integration-check'), { settings: tuned({ types: { finish: false } }) })
    expect(r.session.cueHistory.some(c => c.kind === 'finish' || c.key.startsWith('detail:'))).toBe(false)
    const first = mainCues(r)[0]
    expect(first.shown_pause).toBe('pz-1')
    expect(first.label).toMatch(/^SKIPPED/)
    valid(r)
  })

  it('ANSWER off: no answer at the question; the speaker is still sent back after it', async () => {
    const r = await runReplay(script('run-a'), { settings: tuned({ types: { answer: false } }) })
    expect(r.session.cueHistory.some(c => c.label.startsWith('ANSWER'))).toBe(false)
    expect(mainCues(r).some(c => c.label.startsWith('BACK TO'))).toBe(true)
  })

  it('YOUR ANSWER off: the deferred question no longer takes the slot, NEXT does', async () => {
    const r = await runReplay(script('run-b'), { settings: tuned({ types: { your_answer: false } }) })
    expect(r.session.cueHistory.some(c => c.label.startsWith('YOUR ANSWER'))).toBe(false)
    expect(mainCues(r).find(c => c.shown_pause === 'pz-5')?.label).toMatch(/^NEXT/)
  })

  it('CHECK and BACK TO off', async () => {
    const c = await runReplay(script('run-c'), { settings: tuned({ types: { check: false } }) })
    expect(c.session.cueHistory.some(x => x.kind === 'contradiction')).toBe(false)
    const a = await runReplay(script('run-a'), { settings: tuned({ types: { back_to: false } }) })
    expect(a.session.cueHistory.some(x => x.label.startsWith('BACK TO'))).toBe(false)
  })
})

describe('minimum gap', () => {
  it('no new main cue until the gap has passed since the last one was cleared', async () => {
    const plain = await runReplay(script('run-a'), { settings: tuned() })
    const gapped = await runReplay(script('run-a'), { settings: tuned({ min_gap_s: 10 }) })
    expect(mainCues(gapped).length).toBeLessThan(mainCues(plain).length)
    const shown = mainCues(gapped)
    for (let i = 1; i < shown.length; i++) {
      const prev = shown[i - 1]
      // Replaced while still on the lens is allowed; after it went away, the lens stays blank 10 s.
      if (prev.cleared?.reason !== 'superseded') expect(shown[i].shown_ms! - prev.cleared!.at_ms).toBeGreaterThanOrEqual(10_000)
    }
    valid(gapped)
  })

  it('auto-hide counts as hidden: the gap starts when the lens hid the cue', async () => {
    // NEXT shows at 4.5 s and auto-hides at 7.5 s, so the question's pause at 10.2 s is inside a 10 s gap.
    const r = await runReplay(script('run-a'), { settings: tuned({ min_gap_s: 10, auto_hide_s: 3 }) })
    const shown = mainCues(r)
    expect(shown[0].shown_ms).toBe(4500)
    expect(shown.find(c => c.shown_pause === 'pz-2')).toBeUndefined()
    expect(shown[1].shown_ms).toBeGreaterThanOrEqual(4500 + 3000 + 10_000)
    // Without auto-hide the answer still replaces the NEXT cue that is on the lens.
    const visible = await runReplay(script('run-a'), { settings: tuned({ min_gap_s: 10 }) })
    expect(mainCues(visible).find(c => c.label.startsWith('ANSWER'))?.shown_pause).toMatch(/^pz-now-/) // Dec 19: at once
  })
})

describe('time cues', () => {
  // Tiny budgets for the first two sections: the speaker is soon behind plan; a 300 s limit is never tight.
  const behind = () => timed(300, [{ title: 'Problem', seconds: 1 }, { title: 'How it works', seconds: 1 }])

  it('behind_or_end warns when behind plan; end only near the end; off never', async () => {
    const both = await runReplay(behind(), { settings: tuned() })
    expect(statusCues(both).some(c => c.kind === 'timing' && /move to/.test(c.text))).toBe(true)
    const end = await runReplay(behind(), { settings: tuned({ timing: { time_cues: 'end' } }) })
    expect(statusCues(end).some(c => c.kind === 'timing')).toBe(false)
    const tight = await runReplay(timed(30), { settings: tuned({ timing: { time_cues: 'end' } }) })
    expect(statusCues(tight).some(c => c.kind === 'timing' && c.shown_pause)).toBe(true)
    // (Over-time reminders are their own switch, timing.over_time: off here, tested in qa-timer.test.ts.)
    const off = await runReplay(timed(30), { settings: tuned({ timing: { time_cues: 'off', over_time: false } }) })
    expect(statusCues(off)).toHaveLength(0)
    const typeOff = await runReplay(timed(30), { settings: tuned({ types: { time: false } }) })
    expect(statusCues(typeOff)).toHaveLength(0)
  })

  it('fixed warnings: each once, in the last section too, only marks the limit reaches', async () => {
    const r = await runReplay(timed(40), { settings: tuned({ timing: { time_cues: 'off', warn_60: true, warn_30: true, warn_0: true } }) })
    const warns = statusCues(r).filter(c => c.key.startsWith('warn:'))
    // 1:00 can't happen in a 40 s pitch; 0:30 at the first pause after 10 s; Time up after 40 s.
    expect(warns.map(c => c.text)).toEqual(['30 s left', 'Time up'])
    expect(warns.every(c => c.label === 'TIME' && c.kind === 'timing' && c.shown_pause)).toBe(true)
    expect(warns[0].shown_ms).toBeGreaterThanOrEqual(10_000)
    expect(warns[1].shown_ms).toBeGreaterThanOrEqual(40_000)
    expect(new Set(warns.map(c => c.key)).size).toBe(warns.length)
    valid(r)
    // Off by default, and nothing without a time limit.
    const none = await runReplay(timed(40), { settings: tuned({ timing: { time_cues: 'off', over_time: false } }) })
    expect(statusCues(none)).toHaveLength(0)
    const noLimit = await runReplay(script('run-a'), { settings: tuned({ timing: { warn_0: true, warn_30: true } }) })
    expect(statusCues(noLimit).some(c => c.key.startsWith('warn:'))).toBe(false)
  })
})
