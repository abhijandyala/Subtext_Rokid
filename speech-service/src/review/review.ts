// The debrief after End. Every observation is tied to an utterance and/or a
// source; nothing is a score (PRD p.19). Audio gaps stay gaps.
//
// Each item carries a `kind` and the fields the phone builds its rows from (label, summary, said/says,
// times). `text` stays a complete plain sentence too: older phones and Notion read only that.
//
// Only what the speaker reached is judged: a pitch stopped after slide 1 lists nothing from slide 2 on
// as skipped; those sections are "not reached" in pacing.
import type { ReviewItem, SessionReview, SourceRef } from '../contract'
import { CONTRACT_VERSION } from '../contract'
import { msgId } from '../ids'
import { formatQuantity, keywords, oneLine, overlap, stripFillers } from '../text/normalize'
import { isFurniture, usableDetails, type Detail, type Point, type Prepared, type Section } from '../prep/model'
import type { Contradiction, LiveSession, Utt } from '../live/session'

type Pacing = SessionReview['review']['pacing'][number]

/** A moment, rounded down: 13.8 s → "0:13". */
export const mss = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/** Where a fact came from, as a person would say it: "Slide 3", "Your correction". */
export function refText(src: Pick<SourceRef, 'source_id' | 'ref'>): string {
  if (src.source_id === 'correction') return 'Your correction'
  const ref = oneLine(src.ref)
  let m: RegExpExecArray | null
  if ((m = /^slide (\d+)/i.exec(ref))) return `Slide ${m[1]}`
  if ((m = /^para(?:graph)? (\d+)/i.exec(ref))) return `Paragraph ${m[1]}`
  if ((m = /^page (\d+)/i.exec(ref))) return `Page ${m[1]}`
  if ((m = /^speaker notes (\d+)/i.exec(ref))) return `Your notes for slide ${m[1]}`
  return ref.charAt(0).toUpperCase() + ref.slice(1)
}

/** A section title without a trailing period or colon, on one line. */
export const cleanTitle = (t: string) => oneLine(t).replace(/\s*[.:]\s*$/, '')

/** At most 140 characters, cut at a word. */
export function short(s: string, max = 140): string {
  if (s.length <= max) return s
  const cut = s.slice(0, max - 1)
  const at = cut.lastIndexOf(' ')
  return `${(at > max / 2 ? cut.slice(0, at) : cut).replace(/[\s,;:.·-]+$/, '')}…`
}

/**
 * Straight quotes from the speaker's own material ("What's next", a label in "quotes") as typographic
 * ones. Review copy only: the lens text is built elsewhere and doesn't change.
 */
export function curly(s: string): string {
  return s
    .replace(/(^|[\s(\[{“‘—–-])"/g, '$1“')
    .replace(/"/g, '”')
    .replace(/(^|[\s(\[{“—–-])'(?=\p{L})/gu, '$1‘')
    .replace(/'/g, '’')
}

/** Words shown to the person (text, label, summary, section title) typeset; figures stay as written. */
const typeset = (i: ReviewItem): ReviewItem => ({
  ...i,
  text: curly(i.text),
  ...(i.label !== undefined ? { label: curly(i.label) } : {}),
  ...(i.summary !== undefined ? { summary: curly(i.summary) } : {}),
  ...(i.section_title !== undefined ? { section_title: curly(i.section_title) } : {}),
})

const same = (a: string, b: string) => cleanTitle(a).toLowerCase() === cleanTitle(b).toLowerCase()
/** The summary already starts with the label ("Paying customers this month: 13" under "Paying customers"). */
const leadsWith = (summary: string, label: string) => {
  const s = summary.toLowerCase().replace(/^(the|a|an)\s+/, '')
  const l = cleanTitle(label).toLowerCase()
  return !!l && s.startsWith(l) && !/^[\p{L}\p{N}]/u.test(s.slice(l.length))
}
const round1 = (s: number) => Math.round(s * 10) / 10
const spoken = (u: Utt) => stripFillers(u.text)
const NOT_STRENGTH = new Set(['answer', 'contradiction', 'timing', 'handoff'])

/** Capitalised words that don't start a sentence ("Telegram", "Zetaris"), as keyword stems. */
function properNouns(texts: string[]): string[] {
  const out = new Set<string>()
  for (const t of texts)
    for (const sentence of t.split(/(?<=[.!?:])\s+|\n+/)) {
      const words = sentence.trim().split(/\s+/)
      for (const w of words.slice(1)) {
        const m = /^[“"‘'(]?(\p{Lu}\p{L}{3,})/u.exec(w)
        if (m) for (const k of keywords(m[1])) out.add(k)
      }
    }
  return [...out]
}

export function buildReview(s: LiveSession, p: Prepared): SessionReview {
  const finals = s.order.map(id => s.utts.get(id)!).filter(u => u.final)
  const startOf = (id: string | undefined) => (id ? s.utts.get(id)?.start_ms : undefined)
  const mine = (sec: Section | undefined) => !!sec && (!sec.presenter_id || !p.wearer_presenter_id || sec.presenter_id === p.wearer_presenter_id)
  const nameOf = (id: string | undefined) => p.team.find(t => t.presenter_id === id)?.name ?? 'A teammate'
  const lastSection = p.sections[p.sections.length - 1]

  const points = new Map<string, { pt: Point; sec: Section }>()
  const details = new Map<string, { d: Detail; pt: Point; sec: Section }>()
  for (const sec of p.sections)
    for (const pt of sec.points) {
      points.set(pt.point_id, { pt, sec })
      for (const d of pt.details) details.set(d.detail_id, { d, pt, sec })
    }
  const where = (pt: Point, sec: Section) => ({ point_id: pt.point_id, section_id: sec.section_id, section_title: cleanTitle(sec.title), label: oneLine(pt.label) })

  // Reach: the furthest section the talk got to (questions and answers don't move it). Nothing heard: none.
  const talk = finals.filter(u => !u.answer_window && !u.question)
  const furthest = talk.reduce((m, u) => (u.section !== undefined ? Math.max(m, u.section) : m), -1)

  // ---- Pacing: from the first word in a section to the first word of a later one.
  const pacing: Pacing[] = p.sections.map(sec => {
    const own = talk.filter(u => u.section === sec.order)
    const src = sec.points[0]?.sources[0]
    const base: Pacing = {
      section_id: sec.section_id,
      title: cleanTitle(sec.title),
      ...(p.time_limit_s ? { planned_s: sec.est_duration_s } : {}),
      actual_s: 0,
      ...(src ? { ref: src.ref, source_id: src.source_id } : {}),
      ...(mine(sec) ? {} : { presenter: nameOf(sec.presenter_id) }),
    }
    if (!own.length) return { ...base, status: sec.order < furthest ? 'skipped' : 'not_reached' }
    const start = Math.min(...own.map(u => u.start_ms))
    const later = talk.filter(u => (u.section ?? -1) > sec.order && u.start_ms > start).map(u => u.start_ms)
    const end = later.length ? Math.min(...later) : Math.max(...own.map(u => u.end_ms))
    const qa = finals.filter(u => (u.answer_window || u.question) && u.start_ms >= start && u.start_ms < end).reduce((n, u) => n + (u.end_ms - u.start_ms), 0)
    return { ...base, actual_s: round1((end - start) / 1000), start_ms: Math.round(start), end_ms: Math.round(end), qa_s: round1(qa / 1000), status: 'spoken' }
  })

  // ---- Wrong figures: one item per fact, however many times it was said.
  const missed: ReviewItem[] = []
  const teammate: ReviewItem[] = []
  const byDetail = new Map<string, Contradiction[]>()
  /** Facts said wrong and never put right afterwards: no praise for them. */
  const stillWrong = new Set<string>()
  for (const c of s.contradictions) byDetail.set(c.detail_id, [...(byDetail.get(c.detail_id) ?? []), c])
  for (const [detail_id, group] of byDetail) {
    const info = details.get(detail_id)
    if (!info) continue
    const { d, pt, sec } = info
    const first = group[0]
    const at = startOf(first.utterance_id) ?? first.at_ms
    const lastAt = Math.max(...group.map(c => startOf(c.utterance_id) ?? c.at_ms))
    // Fixed: the right figure said after the last wrong one (a check cue cleared by it counts too).
    const ids = new Set(group.map(c => c.id))
    const fixes = [startOf(s.detailHits.get(detail_id)?.utterance_id)]
    for (const cue of s.cueHistory)
      if (cue.kind === 'contradiction' && cue.target.contradiction_id && ids.has(cue.target.contradiction_id) && cue.cleared?.reason === 'spoken') fixes.push(startOf(cue.cleared.utterance_id))
    const after = fixes.filter((t): t is number => t !== undefined && t > lastAt)
    const fixed_ms = after.length ? Math.round(Math.min(...after)) : undefined
    if (fixed_ms === undefined) stillWrong.add(detail_id)
    const said = first.said_q ? formatQuantity(first.said_q) : oneLine(first.said)
    const repeat = group.length
    missed.push({
      kind: 'wrong',
      text: `You said “${said}”. ${refText(d.source)} says ${d.text}.${repeat > 1 ? ` You said it ${repeat} times.` : ''}${fixed_ms !== undefined ? ` You fixed it at ${mss(fixed_ms)}.` : ''}`,
      ...where(pt, sec),
      said,
      says: d.text,
      repeat,
      ...(fixed_ms !== undefined ? { fixed_ms } : {}),
      at_ms: Math.round(at),
      utterance_ids: group.map(c => c.utterance_id),
      sources: [d.source],
    })
  }

  // ---- Skipped points and left-out figures, in reached sections only. Slide furniture is not a point.
  for (const sec of p.sections) {
    if (sec.order > furthest) continue
    const dest = mine(sec) ? missed : teammate
    const presenter = mine(sec) ? {} : { presenter: nameOf(sec.presenter_id) }
    const said = talk.filter(u => u.section === sec.order).map(u => keywords(spoken(u)))
    for (const pt of sec.points) {
      if (isFurniture(pt, sec === lastSection)) continue
      const hit = s.pointHits.get(pt.point_id)
      if (!hit) {
        const core = keywords(`${pt.label} ${pt.summary}`)
        const names = properNouns([pt.label, pt.summary, pt.sources[0]?.excerpt ?? ''])
        const touched = said.some(kw => overlap(core, kw) >= 2 || names.some(n => kw.includes(n)))
        const label = oneLine(pt.label)
        const summary = short(oneLine(pt.summary))
        dest.push({
          kind: 'skipped',
          text: !summary ? label : same(label, sec.title) || same(summary, label) || leadsWith(summary, label) ? summary : `${label}: ${summary}`,
          ...where(pt, sec),
          summary,
          touched,
          ...presenter,
          utterance_ids: [],
          sources: pt.sources.slice(0, 1),
        })
        continue
      }
      for (const d of usableDetails(pt)) {
        if (!d.quantity || s.detailHits.has(d.detail_id) || byDetail.has(d.detail_id)) continue
        dest.push({
          kind: 'figure_missing',
          text: `You left out ${d.text} (${oneLine(pt.label)}).`,
          ...where(pt, sec),
          says: d.text,
          ...presenter,
          utterance_ids: [hit.utterance_id],
          sources: [d.source],
        })
      }
    }
  }

  // ---- What went well. Never a figure still wrong at the end, nor slide furniture.
  const strengths: ReviewItem[] = []
  const credited = new Set<string>()
  const furniture = (pt: Point, sec: Section) => isFurniture(pt, sec === lastSection)
  // A point or figure the glasses showed, then said.
  for (const cue of s.cueHistory) {
    if (cue.slot !== 'main' || cue.shown_ms === undefined || cue.cleared?.reason !== 'spoken' || !cue.cleared.utterance_id) continue
    if (NOT_STRENGTH.has(cue.kind)) continue
    const u = s.utts.get(cue.cleared.utterance_id)
    if (!u || u.speaker === 'other') continue
    const secs = Math.max(0, Math.round((u.start_ms - cue.shown_ms) / 1000))
    const when = secs === 0 ? 'right' : `${secs} s`
    const t = cue.target
    const fig = t.detail_id && s.detailHits.has(t.detail_id) ? details.get(t.detail_id) : undefined
    const pnt = !fig && t.point_id && s.pointHits.has(t.point_id) ? points.get(t.point_id) : undefined
    const at = fig ?? pnt
    if (!at || !mine(at.sec) || furniture(at.pt, at.sec) || (fig && stillWrong.has(fig.d.detail_id))) continue
    const key = fig ? `d:${fig.d.detail_id}` : `p:${at.pt.point_id}`
    if (credited.has(key)) continue
    credited.add(key)
    const label = oneLine(at.pt.label)
    strengths.push({
      kind: fig ? 'figure' : 'covered',
      text: fig ? `Said ${fig.d.text} (${label}) ${when} after the glasses showed it.` : `Covered “${label}” ${when} after the glasses showed it.`,
      ...where(at.pt, at.sec),
      ...(fig ? { says: fig.d.text } : {}),
      at_ms: Math.round(u.start_ms),
      utterance_ids: [u.id],
      sources: fig ? [fig.d.source] : at.pt.sources.slice(0, 1),
    })
  }
  // Exact figures given (numbers only: a detail like "a few words" isn't a figure). One line per moment.
  const told = new Set(strengths.flatMap(x => x.utterance_ids))
  for (const sec of p.sections) {
    if (!mine(sec)) continue
    for (const pt of sec.points) {
      if (furniture(pt, sec)) continue
      for (const d of usableDetails(pt)) {
        const hit = s.detailHits.get(d.detail_id)
        if (!hit || !d.quantity || hit.speaker === 'other' || told.has(hit.utterance_id) || stillWrong.has(d.detail_id)) continue
        told.add(hit.utterance_id)
        const label = oneLine(pt.label)
        const value = d.text.toLowerCase()
        const named = label.toLowerCase().split(/\s+/).every(w => value.includes(w))
        strengths.push({
          kind: 'figure',
          text: named ? `Gave the exact figure: ${d.text}.` : `Gave the exact figure for “${label}”: ${d.text}.`,
          ...where(pt, sec),
          says: d.text,
          at_ms: Math.round(startOf(hit.utterance_id) ?? hit.at_ms),
          utterance_ids: [hit.utterance_id],
          sources: [d.source],
        })
      }
    }
  }
  // Back to the talk after answering (not after an answer with a wrong figure).
  for (const q of s.questionList) {
    if (!q.answered) continue
    const answer = q.answered
    if (s.contradictions.some(c => c.utterance_id === answer.utterance_id)) continue
    const resumed = finals.find(u => u.start_ms > answer.at_ms && !u.answer_window && !u.question)
    if (!resumed || resumed.start_ms - answer.at_ms >= 15_000) continue
    const secs = Math.max(0, Math.round((resumed.start_ms - answer.at_ms) / 1000))
    const asked = oneLine(q.text)
    strengths.push({
      kind: 'back_on_track',
      text: secs === 0 ? `Went straight back to your talk after answering “${asked}”.` : `Back to your talk ${secs} s after answering “${asked}”.`,
      question_id: q.id,
      at_ms: Math.round(resumed.start_ms),
      utterance_ids: [answer.utterance_id, resumed.id],
      sources: [],
    })
  }
  strengths.sort((a, b) => (a.at_ms ?? 0) - (b.at_ms ?? 0))

  // ---- Questions.
  const answered: ReviewItem[] = []
  const open: ReviewItem[] = []
  for (const q of s.questionList) {
    const sources = q.point_ids.flatMap(id => points.get(id)?.pt.sources.slice(0, 1) ?? [])
    const qu = s.utts.get(q.utterance_id)
    const asked = Math.round(qu?.start_ms ?? q.asked_ms)
    const text = oneLine(q.text)
    if (q.answered) {
      const ans = Math.round(startOf(q.answered.utterance_id) ?? q.answered.at_ms)
      const wrong = s.contradictions.find(c => c.utterance_id === q.answered!.utterance_id)
      const said = wrong ? (wrong.said_q ? formatQuantity(wrong.said_q) : oneLine(wrong.said)) : undefined
      answered.push({
        kind: 'answered',
        text: `“${text}” Asked ${mss(asked)}, answered ${mss(ans)}.${said ? ` The answer had the wrong figure (${said}).` : ''}`,
        question_id: q.id,
        asked_ms: asked,
        answered_ms: ans,
        ...(said ? { said } : {}),
        at_ms: asked,
        utterance_ids: [q.utterance_id, q.answered.utterance_id],
        sources,
      })
      continue
    }
    // The speaker's own question ("So what does this mean?") isn't one left open.
    if (q.speaker === 'wearer') continue
    if (q.speaker !== 'other' && qu) {
      const next = finals[finals.indexOf(qu) + 1]
      if (next && !next.question && next.start_ms - qu.end_ms < 1500) continue
    }
    open.push({
      kind: 'open',
      text: `“${text}” ${q.deferred ? 'You said you’d come back to this, but didn’t.' : 'Not answered.'}`,
      question_id: q.id,
      asked_ms: asked,
      at_ms: asked,
      utterance_ids: [q.utterance_id, ...(q.deferred ? [q.deferred.utterance_id] : [])],
      sources,
    })
  }

  return {
    v: CONTRACT_VERSION,
    type: 'session_review',
    msg_id: msgId(),
    session_id: s.session_id,
    transcript: finals.map(u => ({ utterance_id: u.id, start_ms: Math.round(u.start_ms), end_ms: Math.round(u.end_ms), speaker: u.speaker, text: u.text })),
    // A socket that closed and came back with no audio missing leaves a zero-length mark: not a gap.
    // (If no audio came after it, the loss is real and it stays.)
    gaps: s.gaps.filter(g => g.to_ms - g.from_ms >= 50 || s.audioMs <= g.to_ms + 100).map(g => ({ ...g })),
    review: {
      strengths: strengths.map(typeset),
      pacing: pacing.map(x => ({ ...x, title: curly(x.title) })),
      answered_questions: answered.map(typeset),
      open_questions: open.map(typeset),
      missed_points: missed.map(typeset),
      teammate_missed: teammate.map(typeset),
    },
  }
}
