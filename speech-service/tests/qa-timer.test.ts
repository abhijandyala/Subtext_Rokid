// Dec 19: the pitch clock (session_clock), over-time reminders, Q&A mode, fast answers from the
// materials (fake model only) and question_asked for the team on Telegram.
import { describe, expect, it } from 'vitest'
import { fileURLToPath } from 'node:url'
import { validateMessage, type CueShow, type CueUpdate, type NextLine, type QuestionAsked, type SessionClock } from '../src/contract'
import { setStructuredCallerForTests, type StructuredCaller } from '../src/ai/provider'
import { ANSWER_MAX_CALLS, checkAnswer, materialsText, modelAnswerer, numbersIn, type AnswerInput, type Answerer, type AnswerResult } from '../src/live/answer'
import { isQaOpener } from '../src/live/session'
import { sessionSettings } from '../src/live/settings'
import { ScriptedTranscriber } from '../src/live/transcriber'
import { loadScript, runReplay, type ReplayResult, type ReplayScript } from '../src/replay/run'
import type { PrepMessage } from '../src/prep/talk-store'
import type { SpeakerLabel } from '../src/contract'

const runA = () => loadScript(fileURLToPath(new URL('../fixtures/runs/run-a.json', import.meta.url)))
type Line = { at: number; dur: number; text: string; speaker?: SpeakerLabel }

/** Settings as the phone sends them (defaults for everything not named), with today's 1 s wait and no gap. */
const settings = (o: { cues?: Record<string, unknown>; timing?: Record<string, unknown> } = {}) => ({
  cues: { wait_ms: 1000, min_gap_s: 0, ...o.cues },
  lens: { auto_hide_s: 0 },
  timing: { ...o.timing },
})

const team = (solo = false) => (solo ? [{ presenter_id: 'p-abhi', name: 'Abhi', sections: ['problem', 'how it works', 'customer proof', 'the ask'] }] : [{ presenter_id: 'p-abhi', name: 'Abhi', sections: ['problem', 'how it works', 'customer proof'] }, { presenter_id: 'p-adhvik', name: 'Adhvik', sections: ['the ask'] }])
const upsert = (o: { limit?: number | null; solo?: boolean } = {}) =>
  ({ v: 0, type: 'talk_upsert', msg_id: `fx-up-${o.limit}-${o.solo}`, talk_id: 'talk-demo', title: 'Demo pitch', ...(o.limit !== null ? { time_limit_s: o.limit ?? 180 } : {}), team: team(o.solo), wearer_presenter_id: 'p-abhi' }) as unknown as PrepMessage

/** run-a, then the wearer opens the floor and two questions come: one the deck answers, one it doesn't. */
const QA_LINES: Line[] = [
  { at: 36, dur: 2, text: 'Thank you. Happy to take any questions.' },
  { at: 41, dur: 2, speaker: 'other', text: 'How fast did you get your first customer?' },
  { at: 47, dur: 2, text: 'Within forty eight hours.' },
  { at: 52, dur: 2, speaker: 'other', text: 'Who are your competitors?' },
]
function withLines(lines: Line[], o: { end_at?: number; prep?: PrepMessage[] } = {}): ReplayScript {
  const base = runA()
  return { ...base, prep: [...(base.prep ?? []), ...(o.prep ?? [])], lines: [...base.lines, ...lines], end_at: o.end_at ?? 62 }
}
const qaScript = (prep: PrepMessage[] = []) => withLines(QA_LINES, { prep })

const of = <T extends string>(r: ReplayResult, type: T) => r.out.filter(o => o.msg.type === type) as Array<{ t_ms: number; msg: Extract<ReplayResult['out'][number]['msg'], { type: T }> }>
const clocks = (r: ReplayResult) => of(r, 'session_clock') as Array<{ t_ms: number; msg: SessionClock }>
const asked = (r: ReplayResult) => (of(r, 'question_asked') as Array<{ t_ms: number; msg: QuestionAsked }>).map(o => o.msg)
const valid = (r: ReplayResult) => {
  for (const { msg } of r.out) expect(validateMessage(msg), msg.type).toMatchObject({ ok: true })
}
/** Lets a model answer land between audio frames, as it would live. */
const yieldEvery = async () => {
  await new Promise(r => setImmediate(r))
}

// ---------------------------------------------------------------------------

describe('the pitch clock (session_clock)', () => {
  it('goes out at Start and again every 30 s of audio, with the limit', async () => {
    const r = await runReplay(withLines([], { end_at: 75 }), { settings: settings() })
    const c = clocks(r)
    expect(c[0].t_ms).toBe(0)
    expect(c[0].msg).toMatchObject({ elapsed_ms: 0, time_limit_s: 180, phase: 'talk' })
    expect(c[0].msg.phase_started_ms).toBeUndefined()
    expect(c.map(x => x.msg.elapsed_ms)).toEqual([0, 30_000, 60_000])
    for (const x of c) expect(x.msg.elapsed_ms).toBe(x.t_ms)
    valid(r)
  })

  it('says null for a talk with no limit (the lens counts up), and goes out without settings too', async () => {
    const r = await runReplay(withLines([], { prep: [upsert({ limit: null })], end_at: 10 }))
    expect(clocks(r).map(x => x.msg.time_limit_s)).toEqual([null])
  })

  it('a new limit from the phone mid-pitch goes out at once', async () => {
    const script = withLines([], { end_at: 20 })
    script.events = [{ at: 12, prep: upsert({ limit: 90 }) }]
    const r = await runReplay(script, { settings: settings() })
    expect(clocks(r).map(x => x.msg.time_limit_s)).toEqual([180, 90])
    expect(clocks(r)[1].msg.elapsed_ms).toBe(12_000)
  })

  it('clockNow is what a page that reattaches gets: where the pitch is now', async () => {
    const r = await runReplay(qaScript(), { settings: settings() })
    const now = r.session.clockNow()
    expect(now).toMatchObject({ type: 'session_clock', phase: 'qa', phase_started_ms: 36_000, time_limit_s: 180 })
    expect(now.elapsed_ms).toBe(62_000)
  })
})

describe('Q&A mode', () => {
  it('recognises the openers', () => {
    for (const t of ['Any questions?', 'Thank you. Happy to take questions.', 'Let’s open it up for questions.', 'We’d love your questions.', "We'd love your questions.", 'Thanks everyone. Questions?', 'questions?', 'Are there any other questions?', 'We open the floor to questions now.'])
      expect(isQaOpener(t.replace(/’/g, "'")), t).toBe(true)
    for (const t of ['Our customers had questions about price.', 'What questions do judges ask?', 'This answers the question.']) expect(isQaOpener(t), t).toBe(false)
  })

  it('the wearer’s opener starts Q&A: clock with the phase start, and the opener is not a question', async () => {
    const r = await runReplay(qaScript(), { settings: settings() })
    expect(r.session.phase).toBe('qa')
    expect(r.session.qaStartedMs).toBe(36_000)
    const qa = clocks(r).filter(c => c.msg.phase === 'qa')
    expect(qa[0].msg).toMatchObject({ phase: 'qa', phase_started_ms: 36_000 })
    expect(r.session.questionList.map(q => q.text)).toEqual(['Is anyone paying?', 'How fast did you get your first customer?', 'Who are your competitors?'])
    expect(r.session.log.some(l => l.includes('[qa] Q&A started at 00:36.0'))).toBe(true)
    // The review's pacing ends with the talk: Q&A answers are not part of the last section.
    for (const p of r.review.review.pacing) if (p.end_ms !== undefined) expect(p.end_ms).toBeLessThanOrEqual(36_000)
    valid(r)
  })

  it('an opener only the final text has (the pause settled a shorter partial) still starts Q&A', async () => {
    const script = withLines([{ at: 36, dur: 2, text: 'Thanks everyone. Questions?' }], { end_at: 45 })
    const lines = script.lines.map(l => ({ start_ms: l.at * 1000, end_ms: (l.at + l.dur) * 1000, text: l.text, speaker: l.speaker ?? ('wearer' as const) }))
    const r = await runReplay(script, { settings: settings(), transcriber: new ScriptedTranscriber(lines, { finalLagMs: 2500, partialEveryMs: 300 }) })
    const opener = [...r.session.utts.values()].find(u => u.text === 'Thanks everyone. Questions?')!
    expect(opener.settled_text).toBe('Thanks everyone. Questions') // no "?" yet: not an opener at the pause
    expect(r.session.phase).toBe('qa')
    expect(r.session.qaStartedMs).toBe(36_000)
    expect(r.session.questionList.some(q => q.text.includes('Questions'))).toBe(false)
  })

  it('without an opener: the last section reached, half its points made, and someone else asks', async () => {
    const r = await runReplay(withLines([{ at: 37, dur: 2, speaker: 'other', text: 'What is your retention rate?' }], { end_at: 45 }), { settings: settings() })
    expect(r.session.phase).toBe('qa')
    expect(r.session.qaStartedMs).toBe(37_000)
    // run-a's own mid-talk question (8 s, in "How it works") is just an interruption.
    const plain = await runReplay(runA(), { settings: settings() })
    expect(plain.session.phase).toBe('talk')
    expect(clocks(plain).every(c => c.msg.phase === 'talk')).toBe(true)
  })

  it('a voice the audio can’t place starts Q&A only once every point of the last section is made', async () => {
    const half: Line[] = [
      { at: 0.5, dur: 3, text: 'Speakers lose their place when a question changes the order of the talk.' },
      { at: 5, dur: 3, text: 'Our first customer came within 48 hours at 30 dollars a month.' },
      { at: 10, dur: 2, speaker: 'uncertain', text: 'So what does that mean for clinics?' },
    ]
    const script = (lines: Line[]): ReplayScript => ({ ...runA(), lines, end_at: 20 })
    expect((await runReplay(script(half), { settings: settings() })).session.phase).toBe('talk')
    const all = [...half.slice(0, 2), { at: 9, dur: 2, text: 'We now have thirty paying customers this month.' }, { at: 13, dur: 2, speaker: 'uncertain' as const, text: 'What about bigger hospitals?' }]
    expect((await runReplay(script(all), { settings: settings() })).session.phase).toBe('qa')
    // The wearer's own question never does.
    const own = [...all.slice(0, 3), { at: 13, dur: 2, speaker: 'wearer' as const, text: 'What about bigger hospitals?' }]
    expect((await runReplay(script(own), { settings: settings() })).session.phase).toBe('talk')
  })

  it('in Q&A: the next line clears and talk cues stop; answers and checks go on', async () => {
    // The wearer opens the floor early, with the steady line on and points still to make.
    const lines: Line[] = [
      { at: 0.5, dur: 3, text: 'Speakers lose their place when a question changes the order of the talk.' },
      { at: 6, dur: 2, text: 'Any questions so far?' },
      { at: 11, dur: 2, speaker: 'other', text: 'Is anyone paying?' },
      { at: 16, dur: 2, text: 'Our first customer pays twenty dollars a month.' },
      { at: 22, dur: 2, text: 'And the glasses listen during the talk.' },
    ]
    const script: ReplayScript = { ...runA(), lines, end_at: 32 }
    const r = await runReplay(script, { settings: settings({ cues: { next_line: 'always' } }) })
    const at = r.session.qaStartedMs!
    expect(at).toBe(6000)
    const sent = (of(r, 'next_line') as Array<{ t_ms: number; msg: NextLine }>)
    expect(sent[0].msg.text).toBeTruthy()
    const after = sent.filter(l => l.t_ms >= at)
    expect(after.map(l => l.msg.text)).toEqual([null])
    expect(r.session.currentLine).toBeNull()
    const later = r.session.cueHistory.filter(c => c.created_ms >= at)
    expect(later.length).toBeGreaterThan(0)
    expect(later.every(c => c.kind === 'answer' || c.kind === 'contradiction')).toBe(true)
    expect(later.some(c => c.label.startsWith('ANSWER') && c.shown_pause)).toBe(true)
    expect(later.some(c => c.kind === 'contradiction')).toBe(true) // "twenty dollars": the deck says $30/month
    expect(r.session.cueHistory.some(c => c.slot === 'status' && c.created_ms >= at)).toBe(false)
    // Said in Q&A, so it doesn't count as the talk going on (the review's pacing agrees).
    expect([...r.session.utts.values()].filter(u => u.start_ms >= at && !u.question).every(u => u.answer_window)).toBe(true)
    valid(r)

    // With the pause-only setting, no NEXT at a pause after the opener either.
    const paused = await runReplay(script, { settings: settings() })
    expect(paused.session.cueHistory.filter(c => c.created_ms >= at && c.label.startsWith('NEXT'))).toEqual([])
    expect(paused.session.cueHistory.some(c => c.created_ms < at && c.label.startsWith('NEXT'))).toBe(true)
  })
})

// ---------------------------------------------------------------------------

/** A 20 s limit and a speaker who keeps going (a pause every 6 s) to 2:00. */
function overScript(extra: Line[] = []): ReplayScript {
  const lines: Line[] = []
  for (let at = 1; at < 118; at += 6) lines.push({ at, dur: 3, text: 'Speakers lose their place when a question changes the order of the talk.' })
  return { ...runA(), prep: [...(runA().prep ?? []), upsert({ limit: 20 })], lines: [...lines.filter(l => !extra.some(e => Math.abs(e.at - l.at) < 5)), ...extra].sort((a, b) => a.at - b.at), end_at: 120 }
}
const over = (r: ReplayResult) => r.session.cueHistory.filter(c => c.key.startsWith('over:') || c.key.startsWith('warn:0'))

describe('over-time reminders', () => {
  it('at the limit, then every 30 s, each shown once for its time', async () => {
    const r = await runReplay(overScript(), { settings: settings({ timing: { time_cues: 'off' } }) })
    const shown = over(r).filter(c => c.shown_pause)
    expect(shown.map(c => c.text)).toEqual(["Time's up · wrap up", 'Over 0:30 · wrap up', 'Over 1:00 · wrap up', 'Over 1:30 · wrap up'])
    expect(shown.every(c => c.label === 'TIME' && c.kind === 'timing' && c.slot === 'status')).toBe(true)
    expect(shown.map(c => c.created_ms)).toEqual([20_000, 50_000, 80_000, 110_000])
    // Each goes after its 10 s on the lens, without waiting for speech.
    for (const c of shown.slice(0, 3)) {
      expect(c.cleared?.reason).toBe('expired')
      expect(c.cleared!.at_ms - c.shown_ms!).toBeGreaterThanOrEqual(10_000)
      expect(c.cleared!.at_ms - c.shown_ms!).toBeLessThan(11_100)
    }
    expect(new Set(over(r).map(c => c.key)).size).toBe(over(r).length)
    valid(r)
  })

  it('warn_0 already says "Time up": no "Time’s up", the 30 s steps still come', async () => {
    const r = await runReplay(overScript(), { settings: settings({ timing: { time_cues: 'off', warn_0: true } }) })
    expect(over(r).filter(c => c.shown_pause).map(c => c.text)).toEqual(['Time up', 'Over 0:30 · wrap up', 'Over 1:00 · wrap up', 'Over 1:30 · wrap up'])
  })

  it('with section time cues on, the old section advice doesn’t come back between reminders', async () => {
    const r = await runReplay(overScript(), { settings: settings({ timing: { time_cues: 'behind_or_end' } }) })
    const after = r.session.cueHistory.filter(c => c.slot === 'status' && c.shown_pause && c.created_ms >= 20_000)
    expect(after.length).toBeGreaterThan(0)
    expect(after.every(c => /wrap up$/.test(c.text))).toBe(true)
  })

  it('stop once Q&A starts', async () => {
    const r = await runReplay(overScript([{ at: 61, dur: 2, text: 'Thank you, any questions?' }]), { settings: settings({ timing: { time_cues: 'off' } }) })
    expect(r.session.qaStartedMs).toBe(61_000)
    expect(over(r).filter(c => c.shown_pause).map(c => c.text)).toEqual(["Time's up · wrap up", 'Over 0:30 · wrap up'])
    expect(r.session.cueHistory.filter(c => c.slot === 'status' && c.created_ms > 61_000)).toEqual([])
  })

  it('timing.over_time off, a time cue switch off, no limit, or no settings: none', async () => {
    for (const s of [settings({ timing: { time_cues: 'off', over_time: false } }), settings({ timing: { time_cues: 'off' }, cues: { types: { time: false } } }), undefined]) {
      const r = await runReplay(overScript(), { settings: s })
      expect(over(r)).toEqual([])
    }
    const noLimit = await runReplay({ ...overScript(), prep: [...(runA().prep ?? []), upsert({ limit: null })] }, { settings: settings() })
    expect(over(noLimit)).toEqual([])
  })
})

// ---------------------------------------------------------------------------

/** A fake model answerer: records calls, answers from a function (or never). */
function fake(reply: (input: AnswerInput) => AnswerResult | null | Promise<AnswerResult | null>) {
  const calls: AnswerInput[] = []
  const answerer: Answerer = async input => {
    calls.push(input)
    return reply(input)
  }
  return { calls, answerer }
}
const updates = (r: ReplayResult) => (of(r, 'cue_update') as Array<{ t_ms: number; msg: CueUpdate }>).map(o => o.msg)
const shows = (r: ReplayResult) => (of(r, 'cue_show') as Array<{ t_ms: number; msg: CueShow }>).map(o => o.msg)

describe('fast answers from the materials', () => {
  it('a good answer replaces the keyword answer in place, labelled from its point', async () => {
    const m = fake(i => (i.question.startsWith('How fast') ? { answer: 'Our first customer came within 48 hours, paying $30 per month.', point_id: 'pt-deck-slide-3-0' } : null))
    const r = await runReplay(qaScript(), { settings: settings(), answerer: m.answerer, tick: yieldEvery })
    // Asked for the room's questions, not for the wearer's: run-a's "Is anyone paying?" and the two in Q&A.
    expect(m.calls.map(c => c.question)).toEqual(['Is anyone paying?', 'How fast did you get your first customer?', 'Who are your competitors?'])
    const input = m.calls[1]
    expect(input.materials.some(p => p.point_id === 'pt-deck-slide-3-0' && p.details.includes('48 hours'))).toBe(true)
    expect(input.materials.some(p => p.sources.some(s => s.excerpt?.includes('30 paying customers')))).toBe(true) // the script's sentences too
    expect(input.context.map(c => c.text).slice(-2)).toEqual(['Our ask is two introductions to clinic networks.', 'Thank you. Happy to take any questions.']) // Dec 19: more of the conversation goes too
    expect(input.context.length).toBeGreaterThan(2)
    // Dec 19: the answer waits for the model (it came in time), so the lens never shows the deck
    // line first and rewrites it a second later.
    expect(shows(r).some(s => s.text === 'First customer · 48 hours')).toBe(false)
    expect(shows(r).find(s => s.text === 'Our first customer came within 48 hours, paying $30 per month.')).toMatchObject({ kind: 'answer', label: 'ANSWER · SLIDE 3' })
    const q2 = asked(r).filter(q => q.question_id === 'q-2')
    expect(q2.map(q => [q.answer_source, q.forward])).toEqual([['materials', false], ['ai', false]])
    expect(q2[0].answer).toBe('First customer · 48 hours')
    expect(q2[1].answer).toBe('Our first customer came within 48 hours, paying $30 per month.')
    valid(r)
  })

  it('an answer with a number the materials don’t have is no answer', async () => {
    const m = fake(() => ({ answer: 'We signed 7 customers in 48 hours.', point_id: 'pt-deck-slide-3-0' }))
    const r = await runReplay(qaScript(), { settings: settings(), answerer: m.answerer, tick: yieldEvery })
    expect(m.calls.length).toBe(3)
    expect(updates(r).some(u => u.text.includes('7 customers'))).toBe(false)
    expect(r.session.log.some(l => l.includes('7 is not in the materials'))).toBe(true)
    // The keyword answer stays; the question the deck can't answer says so, and asks the team.
    expect(asked(r).filter(q => q.question_id === 'q-2').map(q => q.answer_source)).toEqual(['materials', 'materials'])
    expect(shows(r).find(s => s.text.startsWith('Not in your materials'))?.text).toBe('Not in your materials. Your team has the question.')
  })

  it('a slow answer is dropped: the lens keeps what it has', async () => {
    const release: Array<() => void> = []
    const m = fake(() => new Promise(res => release.push(() => res({ answer: 'Our first customer came within 48 hours.', point_id: 'pt-deck-slide-3-0' }))))
    const r = await runReplay(qaScript(), {
      settings: settings(),
      answerer: m.answerer,
      answerBudgetMs: 5,
      // Let the budget pass after each question, then let the model "answer" late.
      tick: async t => {
        if (t === 12_000 || t === 45_000 || t === 56_000) {
          await new Promise(res => setTimeout(res, 30))
          release.splice(0).forEach(f => f())
          await yieldEvery()
        }
      },
    })
    expect(m.calls.length).toBe(3)
    expect(updates(r).some(u => u.text === 'Our first customer came within 48 hours.')).toBe(false)
    expect(r.session.log.filter(l => l.includes('no answer within 0.005 s')).length).toBe(3)
    const q3 = asked(r).filter(q => q.question_id === 'q-3')
    expect(q3.map(q => [q.answer, q.forward])).toEqual([[null, false], [null, true]])
    expect(shows(r).some(s => s.text === 'Not in your materials. Your team has the question.')).toBe(true)
  })

  it('answer_ai off, or no settings: no model call', async () => {
    for (const s of [settings({ cues: { answer_ai: false } }), undefined]) {
      const m = fake(() => ({ answer: 'x', point_id: null }))
      await runReplay(qaScript(), { settings: s, answerer: m.answerer, tick: yieldEvery })
      expect(m.calls).toEqual([])
    }
    // Without the model, a question the deck can't answer says so at once (and is forwarded at once).
    const r = await runReplay(qaScript(), { settings: settings({ cues: { answer_ai: false } }) })
    const q3 = asked(r).filter(q => q.question_id === 'q-3')
    expect(q3).toHaveLength(1)
    expect(q3[0]).toMatchObject({ text: 'Who are your competitors?', speaker: 'other', answer: null, answer_source: null, forward: true })
  })

  it('one call in flight, and one per question', async () => {
    const m = fake(() => new Promise<AnswerResult | null>(() => {})) // never answers
    const r = await runReplay(qaScript(), { settings: settings(), answerer: m.answerer, tick: yieldEvery })
    expect(m.calls.length).toBe(1)
    expect(r.session.log.some(l => l.includes('another answer is on its way'))).toBe(true)
    expect(ANSWER_MAX_CALLS).toBe(20)
  })
})

describe('question_asked and asking the team', () => {
  it('once when asked, again when the model is back; forward only when nothing answers it', async () => {
    const m = fake(() => ({ answer: null, point_id: null }))
    const r = await runReplay(qaScript(), { settings: settings(), answerer: m.answerer, tick: yieldEvery })
    const q3 = asked(r).filter(q => q.question_id === 'q-3')
    expect(q3.map(q => q.forward)).toEqual([false, true])
    expect(q3[1]).toMatchObject({ text: 'Who are your competitors?', asked_ms: 54_000, speaker: 'other', answer: null, answer_source: null })
    // Answered by the deck: never forwarded.
    expect(asked(r).filter(q => q.question_id !== 'q-3').every(q => !q.forward)).toBe(true)
    expect(shows(r).find(s => s.text.startsWith('Not in'))).toMatchObject({ label: 'ANSWER', kind: 'answer', text: 'Not in your materials. Your team has the question.' })
    valid(r)
  })

  it('ask_team off: not forwarded, and the lens doesn’t say so', async () => {
    const r = await runReplay(qaScript(), { settings: settings({ cues: { ask_team: false, answer_ai: false } }) })
    expect(asked(r).some(q => q.forward)).toBe(false)
    expect(shows(r).some(s => s.text === 'Not in your materials.')).toBe(true)
  })

  it('a talk with no other presenters: forwarded (paired teammates may still help), lens says only "Not in your materials"', async () => {
    const r = await runReplay(qaScript([upsert({ solo: true })]), { settings: settings({ cues: { answer_ai: false } }) })
    expect(asked(r).find(q => q.question_id === 'q-3')?.forward).toBe(true)
    expect(shows(r).some(s => s.text === 'Not in your materials.')).toBe(true)
  })

  it('the wearer’s own question during the talk is never forwarded', async () => {
    const lines: Line[] = [{ at: 0.5, dur: 3, text: 'So who else is solving this problem?' }, { at: 5, dur: 3, text: 'Speakers lose their place when a question changes the order of the talk.' }]
    const r = await runReplay({ ...runA(), lines, end_at: 12 }, { settings: settings({ cues: { answer_ai: false } }) })
    expect(asked(r)).toHaveLength(1)
    expect(asked(r)[0]).toMatchObject({ speaker: 'wearer', forward: false })
    expect(shows(r).some(s => s.text.startsWith('Not in'))).toBe(false)
  })
})

// ---------------------------------------------------------------------------

describe('the answer check', () => {
  const materials = 'First customer within 48 hours at $30 per month. Paying customers this month: 30. Two introductions to clinic networks.'
  it('every number must be in the materials', () => {
    expect(checkAnswer('Within 48 hours, at $30 a month.', materials)).toEqual({ ok: true, text: 'Within 48 hours, at $30 a month.' })
    expect(checkAnswer('Within forty-eight hours.', materials).ok).toBe(true)
    expect(checkAnswer('We asked for two introductions.', materials).ok).toBe(true)
    expect(checkAnswer('One of our clinics pays $30 a month.', materials).ok).toBe(true) // "one" is a word here
    expect(checkAnswer('Within 3 days.', materials)).toEqual({ ok: false, why: '3 is not in the materials' })
    expect(checkAnswer('About 1,200 users.', materials).ok).toBe(false)
    expect(checkAnswer('We have 13 paying customers.', `${materials} Paying customers: 13.`, ['13'])).toEqual({ ok: false, why: '13 is a figure no longer in force' })
    expect(numbersIn('1,200 and $30.00 and forty-eight')).toEqual(['1200', '30', '48'])
  })

  it('no answer, too long, dashes', () => {
    expect(checkAnswer(null, materials).ok).toBe(false)
    expect(checkAnswer('  ', materials).ok).toBe(false)
    expect(checkAnswer(Array(30).fill('word').join(' '), materials).ok).toBe(false)
    const cut = checkAnswer(`${Array(18).fill('word').join(' ')}.`, materials)
    expect(cut).toEqual({ ok: true, text: `${Array(16).fill('word').join(' ')}…` })
    expect(checkAnswer('“Within 48 hours — at $30 a month.”', materials)).toEqual({ ok: true, text: 'Within 48 hours, at $30 a month.' })
  })

  it('modelAnswerer makes one live structured call with the materials (fake caller, no network)', async () => {
    const seen: Array<{ name: string; purpose: string; user: string; system: string }> = []
    const caller: StructuredCaller = async req => {
      seen.push({ name: req.name, purpose: req.purpose, user: req.user, system: req.system })
      return { output: { answer: 'Within 48 hours.', point_id: 'p1' } as never, ms: 5, provider: 'openai', model: 'fake' }
    }
    setStructuredCallerForTests(caller)
    try {
      const res = await modelAnswerer()({ question: 'How fast?', context: [{ speaker: 'wearer', text: 'Thanks.' }], materials: [{ point_id: 'p1', section: 'Proof', label: 'First customer', summary: 's', details: ['48 hours'], line: 'l', sources: [{ ref: 'slide 3', excerpt: 'e' }] }] })
      expect(res).toEqual({ answer: 'Within 48 hours.', point_id: 'p1', source: 'materials' })
      expect(seen[0]).toMatchObject({ name: 'answer', purpose: 'live' })
      expect(JSON.parse(seen[0].user)).toMatchObject({ question: 'How fast?', context: ['wearer: Thanks.'], points: [{ point_id: 'p1', details: ['48 hours'] }] })
      expect(seen[0].system).toMatch(/at most 16 words/i)
      setStructuredCallerForTests(async () => ({ output: null, ms: 1, provider: 'openai', model: 'fake', error: 'timeout' }))
      expect(await modelAnswerer()({ question: 'q', context: [], materials: [] })).toBeNull()
    } finally {
      setStructuredCallerForTests(null)
    }
  })
})

describe('settings', () => {
  it('over_time, answer_ai and ask_team reach the session (on by default)', () => {
    expect(sessionSettings({})!.cues).toMatchObject({ overTime: true, answerAi: true, askTeam: true })
    expect(sessionSettings({ timing: { over_time: false }, cues: { answer_ai: false, ask_team: false } })!.cues).toMatchObject({ overTime: false, answerAi: false, askTeam: false })
  })
})

// ---------------------------------------------------------------------------
// Review fixes (Dec 19)

describe('review fixes', () => {
  it('an invented number that only an ID or a slide ref has is still no answer', async () => {
    // run-a's point IDs and refs say 3 and 5 ("pt-deck-slide-3-0", "slide 5"); what the points say doesn't.
    const m = fake(i => (i.question.startsWith('How fast') ? { answer: 'We work with 5 clinics already.', point_id: 'pt-deck-slide-3-0' } : null))
    const r = await runReplay(qaScript(), { settings: settings(), answerer: m.answerer, tick: yieldEvery })
    const materials = m.calls[1].materials
    expect(numbersIn(JSON.stringify(materials))).toContain('5')
    expect(numbersIn(materialsText(materials))).not.toContain('5')
    expect(updates(r).some(u => u.text.includes('5 clinics'))).toBe(false)
    expect(r.session.log.some(l => l.includes('5 is not in the materials'))).toBe(true)
    expect(asked(r).filter(q => q.question_id === 'q-2').map(q => q.answer_source)).toEqual(['materials', 'materials'])
  })

  it('a mention of questions mid-talk is not an opener (Q&A never ends once started)', async () => {
    for (const t of ["We didn't get any questions about privacy from clinics.", 'Customers never had any questions about the price, they just paid.'])
      expect(isQaOpener(t), t).toBe(false)
    for (const t of ['Any questions for us?', 'Are there any questions so far?', 'So, any questions', 'Any questions about pricing?', 'Thanks. Any questions at all.'])
      expect(isQaOpener(t), t).toBe(true)
    const lines: Line[] = [
      { at: 0.5, dur: 3, text: 'Speakers lose their place when a question changes the order of the talk.' },
      { at: 5, dur: 3, text: "We didn't get any questions about privacy from clinics." },
    ]
    const r = await runReplay({ ...runA(), lines, end_at: 12 }, { settings: settings() })
    expect(r.session.phase).toBe('talk')
  })

  it('a session without settings (the Even G2 app) has no Q&A phase: talk cues go on as before', async () => {
    const r = await runReplay(qaScript())
    expect(r.session.phase).toBe('talk')
    expect(r.session.qaStartedMs).toBeNull()
    expect(clocks(r).every(c => c.msg.phase === 'talk')).toBe(true)
    expect(r.session.log.some(l => l.includes('[qa]'))).toBe(false)
  })

  it('an over-time reminder that comes while the speaker is silent gets its 10 s, not the whole 30', async () => {
    // Talks past the 20 s limit to 0:22, then says nothing (one long pause) to 1:40.
    const lines: Line[] = []
    for (let at = 1; at < 20; at += 6) lines.push({ at, dur: 3, text: 'Speakers lose their place when a question changes the order of the talk.' })
    lines.push({ at: 19, dur: 3, text: 'And the glasses listen during the talk.' })
    const script: ReplayScript = { ...runA(), prep: [...(runA().prep ?? []), upsert({ limit: 20 })], lines, end_at: 100 }
    const r = await runReplay(script, { settings: settings({ timing: { time_cues: 'off' } }) })
    const steps = over(r).filter(c => c.key !== 'over:0')
    expect(steps.map(c => c.text)).toEqual(['Over 0:30 · wrap up', 'Over 1:00 · wrap up'])
    for (const c of steps) {
      expect(c.shown_ms).toBe(c.created_ms)
      expect(c.cleared?.reason).toBe('expired')
      expect(c.cleared!.at_ms - c.created_ms).toBeGreaterThanOrEqual(10_000)
      expect(c.cleared!.at_ms - c.created_ms).toBeLessThan(11_100)
    }
    valid(r)
  })
})

describe('review fixes: Q&A openers', () => {
  it('"Any other questions?" in Q&A is not a question: no model call, not forwarded, no "Not in your materials"', async () => {
    const m = fake(() => ({ answer: null, point_id: null }))
    const lines: Line[] = [...QA_LINES, { at: 58, dur: 2, speaker: 'uncertain', text: 'Any other questions?' }]
    const r = await runReplay(withLines(lines, { end_at: 66 }), { settings: settings(), answerer: m.answerer, tick: yieldEvery })
    expect(r.session.phase).toBe('qa')
    expect(r.session.questionList.some(q => q.text.includes('Any other'))).toBe(false)
    expect(m.calls.some(c => c.question.includes('Any other'))).toBe(false)
    expect(asked(r).some(q => q.text.includes('Any other'))).toBe(false)
  })
})
