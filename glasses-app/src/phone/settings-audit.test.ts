// Every row on the Settings screen changes something outside the screen. For each row this switches the
// setting to every other value it offers and checks that one of the places that reads settings comes out
// different: what the speech service runs a pitch with (the wait, the microphone gate, the cue rules, the
// over-time reminders, the Q&A answers), what the glasses draw and do (their look, the corner timer), the
// repeat rule on the lens, or the numbers in the review.
// A row that changed none of them would be a switch wired to nothing; this fails on it by name.
import { describe, expect, it } from 'vitest'
import { lensLook } from '../../../glasses-rokid/lib/lens-settings.ts'
import { sessionSettings } from '../../../speech-service/src/live/settings'
import { PRESETS, presetSettings, type PresetName, type SubtextSettings } from '../contract/settings'
import type { CueShow, PauseStart, TranscriptUpdate } from '../contract/events'
import { SessionModel } from '../session/model'
import type { SessionReview } from './api'
import { lensClasses, linesFor, sampleTimer, sampleView } from './lens-settings'
import { reviewMetrics } from './metrics'
import { getAt, optionsFor, ROWS, withPace, withValue, type Row, type Value } from './settings-model'

/** The same cue twice, `afterS` apart: does the second one show? (cues.repeat_cooldown_s, as the glasses
 *  and the phone's mirror apply it: `new SessionModel({ cooldownMs: repeat_cooldown_s * 1000 })`.) */
function repeatShows(s: SubtextSettings, afterS: number): boolean {
  let n = 0
  const base = () => ({ v: 0 as const, msg_id: `m${++n}`, session_id: 's-audit' })
  const cue = (cue_id: string): CueShow => ({ ...base(), type: 'cue_show', cue_id, kind: 'finish', label: 'NEXT', text: 'Same thing', sources: [{ source_id: 'deck', revision: 1, ref: 'slide 4' }], turn_id: 1, recipient_presenter_id: 'p-me', priority: 5 })
  const pause = (pause_id: string): PauseStart => ({ ...base(), type: 'pause_start', pause_id, at_ms: 0, turn_id: 1 })
  const speech: TranscriptUpdate = { ...base(), type: 'transcript_update', utterance_id: 'u1', text: 'words', final: false, start_ms: 0, end_ms: 1, speaker: 'wearer', turn_id: 1 }
  const m = new SessionModel({ wearerPresenterId: 'p-me', cooldownMs: s.cues.repeat_cooldown_s * 1000 })
  m.setLink('open')
  m.start('s-audit')
  m.receive(speech, 0)
  m.receive(cue('c1'), 0)
  m.receive(pause('p1'), 0)
  m.receive({ ...base(), type: 'cue_clear', cue_id: 'c1', reason: 'spoken' }, 1000)
  m.receive({ ...base(), type: 'pause_end', pause_id: 'p1', at_ms: 1000 }, 1000)
  m.receive(cue('c2'), 2000)
  m.receive(pause('p2'), 1000 + afterS * 1000)
  return m.view().cue === 'Same thing'
}

/** A pitch for the review: 300 words in two minutes (150 a minute), with two custom fillers in it. */
const REVIEW: SessionReview = {
  session_id: 's-audit',
  transcript: [{ utterance_id: 'u1', start_ms: 0, end_ms: 120_000, speaker: 'wearer', text: `${'word '.repeat(296)}honestly right honestly right` }],
  gaps: [],
  review: { strengths: [], pacing: [{ section_id: 'a', title: 'All', actual_s: 120 }], answered_questions: [], open_questions: [], missed_points: [] },
}

/** Everything that reads settings, as one string. The settings object itself is left out of each part, so
 *  a value only counts once something was made of it. */
function effects(s: SubtextSettings): string {
  // Everything the speech service runs the pitch with (the wait, the microphone gate, the cue rules, and
  // anything it maps later, like the Q&A answer and team switches), minus the settings it was made from.
  const { settings: _raw, ...speech } = sessionSettings(s)!
  const metrics = reviewMetrics(REVIEW, s)!
  return JSON.stringify({
    speech,
    glasses: lensLook(s, false),
    repeat: [10, 20, 45, 90].map(after => repeatShows(s, after)),
    review: { verdict: metrics.verdict, target: metrics.target, sections: metrics.sections.map(x => x.verdict), fillers: metrics.fillerWords },
    phonePreview: { lines: linesFor({ ...sampleView(s), status: 'Listening' }, s), classes: lensClasses(s), timer: sampleTimer(s) },
  })
}

/** Every other value a row can take. */
function others(row: Row, s: SubtextSettings): Array<{ label: string; next: SubtextSettings }> {
  const v = getAt(s, row.key)
  if (row.kind === 'switch') return [{ label: String(!v), next: withValue(s, row.key, !v) }]
  // 150 words a minute sits inside the default 100–165: move each end past it.
  if (row.kind === 'number') return [{ label: row.key.endsWith('min_wpm') ? '160' : '140', next: withPace(s, row.key.endsWith('min_wpm') ? 'min' : 'max', row.key.endsWith('min_wpm') ? 160 : 140) }]
  if (row.kind === 'words') return [{ label: 'honestly, right', next: withValue(s, row.key, ['honestly', 'right']) }]
  return optionsFor(row, v).filter(o => o.value !== v).map(o => ({ label: o.label, next: withValue(s, row.key, o.value as Value) }))
}

describe('every Settings row changes something on the glasses, in the speech service or in the review', () => {
  const base = presetSettings('standard')
  for (const row of ROWS) {
    it(`${row.group} · ${row.label} (${row.key})`, () => {
      const before = effects(base)
      const tries = others(row, base)
      expect(tries.length).toBeGreaterThan(0)
      for (const t of tries) {
        expect(getAt(t.next, row.key), `${row.key} → ${t.label} was not kept`).not.toEqual(getAt(base, row.key))
        expect(effects(t.next), `${row.key} → ${t.label} changed nothing`).not.toBe(before)
      }
    })
  }

  it('each value of a row gives its own result (no two options do the same thing)', () => {
    for (const row of ROWS.filter(r => r.kind === 'choice')) {
      const seen = new Map<string, string>()
      for (const o of optionsFor(row, getAt(base, row.key))) {
        const e = effects(withValue(base, row.key, o.value as Value))
        expect(seen.get(e), `${row.key}: “${o.label}” does the same as “${seen.get(e)}”`).toBeUndefined()
        seen.set(e, o.label)
      }
    }
  })
})

describe('the three presets differ where it counts', () => {
  const names = Object.keys(PRESETS) as PresetName[]
  it('no two presets run a pitch the same way', () => {
    const seen = new Set(names.map(n => effects(presetSettings(n))))
    expect(seen.size).toBe(names.length)
  })

  it('Calm waits longest and shows the fewest cue types; Coach me waits least and warns the most', () => {
    const [calm, standard, coach] = (['calm', 'standard', 'coach'] as const).map(n => sessionSettings(presetSettings(n))!)
    expect(calm.pause.thresholdMs).toBeGreaterThan(standard.pause.thresholdMs)
    expect(standard.pause.thresholdMs).toBeGreaterThanOrEqual(coach.pause.thresholdMs) // Dec 19: both 0.5 s, the shortest allowed
    const on = (x: typeof calm) => Object.values(x.cues.types).filter(Boolean).length
    expect(on(calm)).toBeLessThan(on(standard))
    expect(on(coach)).toBe(on(standard))
    const warns = (x: typeof calm) => [x.cues.warn60, x.cues.warn30, x.cues.warn0].filter(Boolean).length
    expect(warns(coach)).toBeGreaterThan(warns(calm))
    expect(warns(calm)).toBeGreaterThan(warns(standard))
    expect(calm.cues.minGapMs).toBeGreaterThan(standard.cues.minGapMs)
    expect(calm.cues.autoHideMs).toBeLessThan(standard.cues.autoHideMs)
  })
})

describe('the Settings sample follows the cue types', () => {
  it('shows a cue of the first type that is on, and none when every main type is off', () => {
    const s = presetSettings('standard')
    expect(sampleView(s).label).toBe('NEXT · SLIDE 4')
    const noNext = withValue(s, 'cues.types.next', false)
    expect(sampleView(noNext).label).toBe('ANSWER · SLIDE 6')
    let none = s
    for (const t of ['next', 'answer', 'check', 'back_to', 'finish', 'skipped', 'your_answer']) none = withValue(none, `cues.types.${t}`, false)
    expect(sampleView(none)).toMatchObject({ label: null, cue: null })
  })
})
