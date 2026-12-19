// Raw claims from every active source → sections, points, conflicts.
// Pure function: same inputs, same IDs, so a rebuild after a correction keeps
// every cue and conflict ID stable.
import type { CorrectionConfirmed, SourceRef, SourceUpsert, TalkUpsert } from '../contract'
import { extractQuantities, formatQuantity, jaccard, keywords, kindsComparable, oneLine, overlap, quantitiesEquivalent, slug, type Quantity } from '../text/normalize'
import { isFurniture, type Conflict, type Detail, type Point, type Prepared, type RawDetail, type RawPoint, type Section } from './model'

export interface AssembleInput {
  talk_id: string
  talk?: TalkUpsert
  /** Active sources, in upload order. */
  sources: SourceUpsert[]
  raw: Map<string, RawPoint[]> // by source_id
  corrections: CorrectionConfirmed[]
  version: number
}

const DECK_FORMATS = new Set(['pdf', 'pptx'])
const refNumber = (ref: string) => /(\d+)\s*$/.exec(ref)?.[1]
const isCloseSection = (title: string) => /\b(ask|close|closing|conclusion|summary|next steps|call to action|thank)\b/i.test(title)

interface Tagged {
  raw: RawPoint
  point_id: string
  details: Detail[]
}

export function assemble(input: AssembleInput): Prepared {
  const { talk, sources } = input
  const ordered = [...sources].sort((a, b) => Number(DECK_FORMATS.has(b.format)) - Number(DECK_FORMATS.has(a.format)))

  // 1. Tag every raw point and detail with stable IDs and a SourceRef.
  const tagged: Tagged[] = []
  for (const src of ordered) {
    const perUnit = new Map<string, number>()
    for (const raw of input.raw.get(src.source_id) ?? []) {
      const i = perUnit.get(raw.unit_ref) ?? 0
      perUnit.set(raw.unit_ref, i + 1)
      const point_id = raw.point_id ?? `pt-${slug(src.source_id)}-${slug(raw.unit_ref)}-${i}`
      const details = raw.details.map((d, j): Detail => ({
        ...d,
        detail_id: `${point_id}-d${j}`,
        source: { source_id: src.source_id, revision: src.revision, ref: raw.unit_ref, excerpt: d.excerpt.slice(0, 200) },
        status: 'approved',
      }))
      tagged.push({ raw, point_id, details })
    }
  }

  // 2. Conflicts: same measure and period, different value, across units.
  const conflicts = findConflicts(tagged)
  const applied = applyCorrections(conflicts, tagged, input.corrections)

  // 3. Sections and points; then the speaker's corrections to single points.
  const sections = buildSections(ordered, tagged, talk, sections => {
    rewordResolved(sections, conflicts)
    applyPointCorrections(sections, input.corrections, applied)
  })

  const unreadable: SourceRef[] = []
  for (const src of ordered)
    for (const u of src.units) if (!u.readable) unreadable.push({ source_id: src.source_id, revision: src.revision, ref: u.ref })

  return {
    talk_id: input.talk_id,
    title: talk?.title,
    version: input.version,
    basis: ordered.map(s => ({ source_id: s.source_id, revision: s.revision })),
    sections,
    unreadable,
    conflicts,
    applied_corrections: applied,
    time_limit_s: talk?.time_limit_s,
    wearer_presenter_id: talk?.wearer_presenter_id,
    team: (talk?.team ?? []).map(p => ({ presenter_id: p.presenter_id, name: p.name })),
    source_formats: Object.fromEntries(ordered.map(s => [s.source_id, s.format])),
  }
}

// ---------------------------------------------------------------------------

function subjectsMatch(a: RawDetail, b: RawDetail, pa: RawPoint, pb: RawPoint): boolean {
  if (a.subject && b.subject && a.subject.toLowerCase() === b.subject.toLowerCase()) return true
  const ka = keywords(a.subject ?? pa.excerpt)
  const kb = keywords(b.subject ?? pb.excerpt)
  return jaccard(ka, kb) >= 0.5 || (overlap(ka, kb) >= 2 && overlap(ka, kb) >= Math.min(ka.length, kb.length) - 1)
}

function findConflicts(tagged: Tagged[]): Conflict[] {
  const all = tagged.flatMap(t => t.details.map(d => ({ t, d })))
  const parent = all.map((_, i) => i)
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])))
  const conflicting = new Set<number>()
  for (let i = 0; i < all.length; i++) {
    for (let j = i + 1; j < all.length; j++) {
      const a = all[i]
      const b = all[j]
      if (!a.d.quantity || !b.d.quantity) continue
      if (a.t === b.t) continue
      if ((a.d.qualifier ?? 'actual') !== (b.d.qualifier ?? 'actual')) continue
      if (!subjectsMatch(a.d, b.d, a.t.raw, b.t.raw)) continue
      if (a.t.raw.source_id === b.t.raw.source_id && a.t.raw.unit_ref === b.t.raw.unit_ref) continue
      if (!conflictComparable(a.d.quantity, b.d.quantity)) continue
      const differ = !quantitiesEquivalent(a.d.quantity, b.d.quantity) && !quantitiesEquivalent(b.d.quantity, a.d.quantity)
      parent[find(i)] = find(j)
      {
        if (differ) {
          conflicting.add(i)
          conflicting.add(j)
        }
      }
    }
  }
  const groups = new Map<number, number[]>()
  for (const i of conflicting) {
    const r = find(i)
    groups.set(r, [...(groups.get(r) ?? []), i])
  }
  // Pull equivalent members of a conflicting group in too (a third source agreeing with one side).
  for (let i = 0; i < all.length; i++) {
    const g = groups.get(find(i))
    if (g && !g.includes(i)) g.push(i)
  }

  const out: Conflict[] = []
  const usedIds = new Set<string>()
  for (const members of groups.values()) {
    const first = all[members[0]]
    const subject = first.d.subject ? first.d.subject : first.t.raw.label
    let conflict_id = `cf-${slug(subject)}-${first.d.quantity!.kind}`
    for (let n = 2; usedIds.has(conflict_id); n++) conflict_id = `cf-${slug(subject)}-${first.d.quantity!.kind}-${n}`
    usedIds.add(conflict_id)
    const options: Conflict['options'] = []
    for (const i of members.sort((x, y) => x - y)) {
      const { d } = all[i]
      d.status = 'conflicted'
      const same = options.find(o => {
        const od = all.find(x => x.d.detail_id === o.detail_ids[0])!.d
        return quantitiesEquivalent(d.quantity!, od.quantity!)
      })
      if (same) same.detail_ids.push(d.detail_id)
      else options.push({ value: d.text, source: d.source, detail_ids: [d.detail_id] })
    }
    out.push({ conflict_id, subject: prettySubject(subject), options })
  }
  return out
}

/** Same unit family: money vs money, a count vs a bare number of the same thing. Never money vs a count. */
function conflictComparable(a: Quantity, b: Quantity): boolean {
  const pair = new Set([a.kind, b.kind])
  if (pair.size === 1) return kindsComparable(a, b)
  return pair.has('number') && pair.has('count')
}

const prettySubject = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

/** Latest decision per target ("conflict:<id>" or "point:<id>"). */
function latestBy(corrections: CorrectionConfirmed[], key: (c: CorrectionConfirmed) => string | undefined) {
  const latest = new Map<string, CorrectionConfirmed>()
  for (const c of corrections) {
    const k = key(c)
    if (!k) continue
    const prev = latest.get(k)
    if (!prev || prev.confirmed_wall <= c.confirmed_wall) latest.set(k, c)
  }
  return latest
}

/**
 * Corrections to one point (the phone's Fix and Don't use). `exclude` drops the point. `custom_value`
 * replaces its text with the speaker's wording, keeps its source references, and replaces its details
 * with the values in that wording. A correction to a point that no longer exists isn't applied.
 * The latest correction per point wins, so a later `use_option` (its option_index is ignored on a point;
 * notes-service always sends one) or a `custom_value` with no value undoes an edit: the point is back as
 * extracted, and its generated spoken line shows again.
 */
function applyPointCorrections(sections: Section[], corrections: CorrectionConfirmed[], applied: string[]) {
  const latest = latestBy(corrections, c => (c.conflict_id ? undefined : c.point_id))
  if (!latest.size) return
  for (const s of sections) {
    s.points = s.points.filter(p => {
      const c = latest.get(p.point_id)
      if (!c) return true
      applied.push(c.correction_id)
      if (c.resolution === 'exclude') return false
      if (c.resolution !== 'custom_value' || !c.value?.trim()) return true
      const value = c.value.trim()
      const [label, ...rest] = value.split(' · ')
      p.wording = value
      p.correction_id = c.correction_id
      if (rest.length && label.trim()) p.label = label.trim().split(/\s+/).slice(0, 4).join(' ')
      p.summary = rest.length ? rest.join(' · ') : value
      p.keywords = [...new Set([...keywords(value), ...p.keywords])]
      const source: SourceRef = { source_id: 'correction', revision: 1, ref: `correction by ${c.author.presenter_id}`, excerpt: value.slice(0, 200) }
      for (const d of p.details) d.status = 'excluded'
      extractQuantities(value).forEach((q, j) =>
        p.details.push({ detail_id: `${p.point_id}-fix-${c.correction_id}-${j}`, text: formatQuantity(q), quantity: q, subject: p.details[0]?.subject, excerpt: value, source, status: 'corrected' }),
      )
      return true
    })
  }
}

const NUMBER = /\$?\d[\d,.]*/
const escape = (s: string) => s.replace(/[$.*+?^{}()|[\]\\]/g, '\\$&')

/**
 * A decided conflict also changes the sentence the phone shows: "13 paying customers" becomes
 * "30 paying customers" once the speaker picks 30 (Don't use: "[not used] paying customers").
 * Source excerpts keep what the material says.
 */
function rewordResolved(sections: Section[], conflicts: Conflict[]) {
  for (const conflict of conflicts) {
    const r = conflict.resolution
    if (!r) continue
    const chosen = r.kind === 'use_option' ? conflict.options[r.option_index ?? -1]?.value : r.kind === 'custom_value' ? r.value?.trim() : undefined
    if (r.kind !== 'exclude' && !chosen) continue
    const ids = new Set(conflict.options.flatMap(o => o.detail_ids))
    const newNum = chosen ? NUMBER.exec(chosen)?.[0] : undefined
    for (const s of sections)
      for (const p of s.points)
        for (const d of p.details) {
          if (!ids.has(d.detail_id) || d.status !== 'excluded') continue
          const oldNum = NUMBER.exec(d.text)?.[0]
          // Swap just the number when both sides have one; else the whole value.
          const [from, to] = oldNum && (newNum || !chosen) ? [oldNum, newNum ?? '[not used]'] : [d.text, chosen ?? '[not used]']
          p.summary = p.summary.replace(new RegExp(`(?<![\\d.,])${escape(from)}(?![\\d])`), to)
        }
  }
}

function applyCorrections(conflicts: Conflict[], tagged: Tagged[], corrections: CorrectionConfirmed[]): string[] {
  const applied: string[] = []
  const latest = latestBy(corrections, c => c.conflict_id)
  const byId = new Map(tagged.flatMap(t => t.details.map(d => [d.detail_id, { t, d }] as const)))
  for (const conflict of conflicts) {
    const c = latest.get(conflict.conflict_id)
    if (!c) continue
    applied.push(c.correction_id)
    const allIds = conflict.options.flatMap(o => o.detail_ids)
    for (const id of allIds) byId.get(id)!.d.status = 'excluded'
    if (c.resolution === 'use_option' && c.option_index !== undefined && conflict.options[c.option_index]) {
      for (const id of conflict.options[c.option_index].detail_ids) byId.get(id)!.d.status = 'corrected'
    } else if (c.resolution === 'custom_value' && c.value) {
      const owner = byId.get(allIds[0])!
      const q = extractQuantities(c.value)[0]
      owner.t.details.push({
        detail_id: `${conflict.conflict_id}-fix`,
        text: c.value.trim(),
        quantity: q,
        subject: owner.d.subject,
        qualifier: owner.d.qualifier,
        excerpt: c.value.trim(),
        source: { source_id: 'correction', revision: 1, ref: `correction by ${c.author.presenter_id}`, excerpt: c.value.trim() },
        status: 'corrected',
      })
    }
    conflict.resolution = {
      correction_id: c.correction_id,
      kind: c.resolution,
      option_index: c.option_index,
      value: c.value,
      author: c.author.presenter_id,
      confirmed_wall: c.confirmed_wall,
    }
  }
  return applied
}

function buildSections(ordered: SourceUpsert[], tagged: Tagged[], talk: TalkUpsert | undefined, correct: (s: Section[]) => void): Section[] {
  const sections: Section[] = []
  const byKey = new Map<string, Section>()
  const hasDeck = ordered.some(s => DECK_FORMATS.has(s.format))
  const formatOf = new Map(ordered.map(s => [s.source_id, s.format]))

  const newSection = (key: string, title: string): Section => {
    const s: Section = { section_id: `sec-${slug(key)}`, title: oneLine(title), est_duration_s: 0, order: sections.length, points: [], keywords: [] }
    sections.push(s)
    byKey.set(key, s)
    return s
  }
  const toPoint = (t: Tagged, section: Section): Point => ({
    point_id: t.point_id,
    section_id: section.section_id,
    label: oneLine(t.raw.label),
    summary: oneLine(t.raw.summary),
    details: t.details,
    keywords: t.raw.keywords,
    sources: [{ source_id: t.raw.source_id, revision: t.raw.revision, ref: t.raw.unit_ref, excerpt: t.raw.excerpt.slice(0, 200) }],
    priority: t.raw.priority,
    order: 0,
  })

  for (const t of tagged) {
    const r = t.raw
    const isDeck = DECK_FORMATS.has(formatOf.get(r.source_id) ?? 'text')
    if (isDeck || !hasDeck) {
      // Speaker notes join the slide they belong to.
      let key = `${r.source_id}-${r.unit_ref}`
      if (r.unit_kind === 'speaker_notes') {
        const n = refNumber(r.unit_ref)
        const slide = [...byKey.keys()].find(k => k.startsWith(`${r.source_id}-`) && refNumber(k) === n)
        if (slide) key = slide
      }
      const section = byKey.get(key) ?? newSection(key, r.section_title ?? r.label)
      section.points.push(toPoint(t, section))
      continue
    }
    // A script or brief alongside a deck: merge into the matching point, else the closest section.
    let best: { p: Point; score: number } | null = null
    for (const s of sections)
      for (const p of s.points) {
        const score = jaccard(p.keywords, r.keywords)
        if (!best || score > best.score) best = { p, score }
      }
    if (best && best.score >= 0.5) {
      const p = best.p
      p.sources.push({ source_id: r.source_id, revision: r.revision, ref: r.unit_ref, excerpt: r.excerpt.slice(0, 200) })
      p.keywords = [...new Set([...p.keywords, ...r.keywords])]
      for (const d of t.details) {
        const dup = p.details.some(x => x.quantity && d.quantity && quantitiesEquivalent(d.quantity, x.quantity) && d.status === 'approved' && x.status === 'approved')
        if (!dup) p.details.push(d)
      }
      continue
    }
    let home: { s: Section; score: number } | null = null
    for (const s of sections) {
      const kw = [...new Set(s.points.flatMap(p => p.keywords))]
      const score = overlap(kw, r.keywords)
      if (!home || score > home.score) home = { s, score }
    }
    const section = home && home.score >= 2 ? home.s : newSection(`${r.source_id}-${r.unit_ref}`, r.section_title ?? r.label)
    section.points.push(toPoint(t, section))
  }

  correct(sections)
  // Drop empty sections, fix order and keywords.
  const kept = sections.filter(s => s.points.length > 0)
  let order = 0
  kept.forEach((s, i) => {
    s.order = i
    s.keywords = [...new Set([...keywords(s.title), ...s.points.flatMap(p => p.keywords)])]
    for (const p of s.points) p.order = order++
    // Slide furniture (event name, track, website) is not a point to say: lowest priority. Before the
    // closing-ask rule, so a closing ask keeps its priority 3.
    for (const p of s.points) if (isFurniture(p, i === kept.length - 1)) p.priority = 1
    if (isCloseSection(s.title)) for (const p of s.points) p.priority = Math.max(p.priority, 3)
  })
  assignPresenters(kept, talk)
  assignDurations(kept, talk?.time_limit_s, talk?.section_budgets)
  return kept
}

function assignPresenters(sections: Section[], talk?: TalkUpsert) {
  if (!talk) return
  const owners = talk.team.flatMap(p => (p.sections ?? []).map(name => ({ presenter_id: p.presenter_id, kw: keywords(name), name: name.toLowerCase() })))
  let previous = talk.wearer_presenter_id
  // The phone (P6) names sections by their exact outline titles. When any name is an exact title,
  // only exact titles count, so "The ask" can't pull in sections that merely mention asking.
  const exactTitle = (s: Section) => owners.find(o => s.title.trim().toLowerCase() === o.name.trim())
  const exactMode = sections.some(s => exactTitle(s))
  for (const s of sections) {
    if (exactMode) {
      s.presenter_id = exactTitle(s)?.presenter_id ?? previous
      previous = s.presenter_id
      continue
    }
    const titleKw = keywords(s.title)
    let best: { id: string; score: number } | null = null
    for (const o of owners) {
      const exact = s.section_id.includes(slug(o.name)) || s.title.toLowerCase() === o.name ? 10 : 0
      const score = exact + overlap(o.kw, titleKw) * 2 + overlap(o.kw, s.keywords)
      if (score > 0 && (!best || score > best.score)) best = { id: o.presenter_id, score }
    }
    s.presenter_id = best?.id ?? previous
    previous = s.presenter_id
  }
}

function assignDurations(sections: Section[], limit?: number, budgets: Array<{ title: string; seconds: number }> = []) {
  const words = sections.map(s => s.points.reduce((n, p) => n + p.summary.split(/\s+/).length, 0) + 8)
  if (!limit) {
    sections.forEach((s, i) => (s.est_duration_s = Math.round(words[i] / 2.5)))
    return
  }
  // The speaker's own budgets win (by title); the other sections share what's left by length.
  const norm = (t: string) => t.trim().toLowerCase()
  const fixed = sections.map(s => budgets.find(b => norm(b.title) === norm(s.title))?.seconds)
  const last = sections.length - 1
  const reserve = sections.length > 1 && fixed[last] === undefined && isCloseSection(sections[last].title) ? Math.min(30, Math.round(limit * 0.15)) : 0
  const rest = Math.max(0, limit - reserve - fixed.reduce<number>((a, x) => a + (x ?? 0), 0))
  const share = sections.map((_, i) => fixed[i] === undefined && !(reserve && i === last))
  const total = words.filter((_, i) => share[i]).reduce((a, b) => a + b, 0) || 1
  sections.forEach((s, i) => {
    s.est_duration_s = fixed[i] ?? (reserve && i === last ? reserve : Math.max(5, Math.round((rest * words[i]) / total)))
  })
}
