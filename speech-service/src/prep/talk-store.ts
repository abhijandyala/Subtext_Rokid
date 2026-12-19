// Holds one talk's prep state and rebuilds the outline when anything changes.
// The heuristic result is published at once; a model (OpenAI or Claude) result replaces it when
// it arrives, if that source revision is still current. Once no extraction is pending, the spoken
// lines (prep/spoken.ts) are written for the points that need one and the outline is published again.
import type { ConflictsReport, CorrectionConfirmed, PrepResult, SourceRemove, SourceUpsert, TalkUpsert } from '../contract'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { CONTRACT_VERSION } from '../contract'
import { msgId } from '../ids'
import { jaccard, keywords, slug } from '../text/normalize'
import { assemble } from './assemble'
import { extractSourceHeuristic } from './extract-heuristic'
import { usableDetails, type Prepared, type RawPoint } from './model'
import { isWearerSection, lineSkips, pointLine, scriptSourceOf, spokenKey, spokenPoints, type SpokenWriter } from './spoken'

export type PrepMessage = TalkUpsert | SourceUpsert | SourceRemove | CorrectionConfirmed
export type Extractor = (source: SourceUpsert) => Promise<RawPoint[] | null>

/** What a point ID was given to, so the same idea keeps its ID when it is extracted again. */
interface IdEntry {
  unit_ref: string
  label: string
  words: string[]
  point_id: string
}
const wordsOf = (p: RawPoint) => keywords(`${p.label} ${p.summary} ${p.excerpt}`)

export class TalkStore {
  talk?: TalkUpsert
  prepared: Prepared
  private sources = new Map<string, SourceUpsert>()
  private corrections: CorrectionConfirmed[] = []
  private raw = new Map<string, RawPoint[]>()
  private rawRevision = new Map<string, number>()
  private version = 0
  private listeners = new Set<(p: Prepared) => void>()
  private pending = new Set<Promise<void>>()
  /** By source_id: every point ID handed out, and what it was for. Never reused for a different idea. */
  private ids = new Map<string, IdEntry[]>()
  private idsFile?: string
  /** Model extractions still out, by "source_id@revision": spoken lines wait for them. */
  private extracting = new Set<string>()
  /** spokenKey → the model's line (null: tried, none good, so the outline sentence shows). */
  private spoken = new Map<string, string | null>()
  private writing = false
  private writeQueued = false

  constructor(
    readonly talk_id: string,
    private opts: { extractor?: Extractor; writer?: SpokenWriter; log?: (l: string) => void; stateDir?: string } = {},
  ) {
    if (opts.stateDir) {
      this.idsFile = join(opts.stateDir, `point-ids-${slug(talk_id)}.json`)
      try {
        this.ids = new Map(Object.entries(JSON.parse(readFileSync(this.idsFile, 'utf8')) as Record<string, IdEntry[]>))
      } catch {
        // first run for this talk
      }
    }
    this.prepared = this.rebuild(false)
  }

  /**
   * Stable point IDs (a correction must still find its point): a point keeps the ID of the
   * earlier point from the same slide or paragraph that it matches by label or wording, across
   * re-extraction (heuristic → model), new revisions and restarts (with stateDir). New ideas get
   * an ID never used before in this source.
   */
  private assignIds(source_id: string, points: RawPoint[]): RawPoint[] {
    const known = this.ids.get(source_id) ?? []
    const pairs: Array<{ i: number; e: IdEntry; score: number }> = []
    points.forEach((p, i) => {
      const w = wordsOf(p)
      for (const e of known) {
        if (e.unit_ref !== p.unit_ref) continue
        const score = (slug(e.label) === slug(p.label) ? 1 : 0) + jaccard(e.words, w)
        if (score >= 0.4) pairs.push({ i, e, score })
      }
    })
    pairs.sort((a, b) => b.score - a.score)
    const given = new Map<number, string>()
    const taken = new Set<string>()
    for (const { i, e, score: _ } of pairs) {
      if (given.has(i) || taken.has(e.point_id)) continue
      given.set(i, e.point_id)
      taken.add(e.point_id)
    }
    const used = new Set(known.map(e => e.point_id))
    const out = points.map((p, i) => {
      let id = given.get(i)
      if (!id) {
        for (let n = 0; !id || used.has(id); n++) id = `pt-${slug(source_id)}-${slug(p.unit_ref)}-${n}`
        used.add(id)
      }
      return { ...p, point_id: id }
    })
    // Remember the latest wording for each ID; keep IDs no longer present (an idea may come back).
    const latest = new Map(out.map(p => [p.point_id!, { unit_ref: p.unit_ref, label: p.label, words: wordsOf(p), point_id: p.point_id! }]))
    this.ids.set(source_id, [...known.filter(e => !latest.has(e.point_id)), ...latest.values()])
    this.saveIds()
    return out
  }

  private saveIds() {
    if (!this.idsFile) return
    try {
      mkdirSync(join(this.idsFile, '..'), { recursive: true })
      writeFileSync(`${this.idsFile}.tmp`, JSON.stringify(Object.fromEntries(this.ids)))
      renameSync(`${this.idsFile}.tmp`, this.idsFile)
    } catch (err) {
      this.opts.log?.(`[prep] couldn't save point ids: ${String(err)}`)
    }
  }

  onChange(cb: (p: Prepared) => void) {
    this.listeners.add(cb)
    return () => void this.listeners.delete(cb)
  }

  /** Resolves once any background model extraction has settled. */
  async settled() {
    while (this.pending.size) await Promise.all([...this.pending])
  }

  apply(msg: PrepMessage) {
    switch (msg.type) {
      case 'talk_upsert':
        this.talk = msg
        break
      case 'source_upsert': {
        const cur = this.sources.get(msg.source_id)
        if (cur && cur.revision > msg.revision) return // stale revision: ignore
        if (cur && cur.revision === msg.revision && JSON.stringify(cur.units) === JSON.stringify(msg.units)) return
        this.sources.set(msg.source_id, msg)
        this.raw.set(msg.source_id, this.assignIds(msg.source_id, extractSourceHeuristic(msg)))
        this.rawRevision.set(msg.source_id, msg.revision)
        this.startModelExtraction(msg)
        break
      }
      case 'source_remove':
        this.sources.delete(msg.source_id)
        this.raw.delete(msg.source_id)
        this.rawRevision.delete(msg.source_id)
        break
      case 'correction_confirmed':
        if (this.corrections.some(c => c.correction_id === msg.correction_id)) return
        this.corrections.push(msg)
        break
    }
    this.rebuild()
  }

  private startModelExtraction(source: SourceUpsert) {
    if (!this.opts.extractor) return
    const tag = `${source.source_id}@${source.revision}`
    this.extracting.add(tag)
    const job = this.opts.extractor(source).then(points => {
      this.extracting.delete(tag)
      if (!points || this.sources.get(source.source_id)?.revision !== source.revision) return this.queueWrite() // failed or superseded
      this.raw.set(source.source_id, this.assignIds(source.source_id, points))
      this.rebuild()
    })
    const tracked = job
      .catch(err => this.opts.log?.(`[prep] extractor error: ${String(err)}`))
      .finally(() => {
        if (this.extracting.delete(tag)) this.queueWrite()
        this.pending.delete(tracked)
      })
    this.pending.add(tracked)
  }

  private rebuild(emit = true): Prepared {
    this.version += 1
    this.prepared = assemble({
      talk_id: this.talk_id,
      talk: this.talk,
      sources: [...this.sources.values()],
      raw: this.raw,
      corrections: this.corrections,
      version: this.version,
    })
    // Lines the model already wrote, for points that haven't changed since.
    const title = this.prepared.title
    for (const sp of spokenPoints(this.prepared)) {
      const line = this.spoken.get(spokenKey(title, sp))
      if (line) this.pointById(sp.point_id)!.spoken = line
    }
    if (emit) for (const cb of this.listeners) cb(this.prepared)
    this.queueWrite()
    return this.prepared
  }

  private pointById(id: string) {
    for (const s of this.prepared.sections) for (const p of s.points) if (p.point_id === id) return p
    return undefined
  }

  /** After this tick's messages (a fixture's sources arrive together), write the lines still missing. */
  private queueWrite() {
    if (!this.opts.writer || this.writeQueued) return
    this.writeQueued = true
    const job = Promise.resolve().then(() => {
      this.writeQueued = false
      return this.writeMissing()
    })
    const tracked = job.catch(err => this.opts.log?.(`[spoken] writer error: ${String(err)}`)).finally(() => this.pending.delete(tracked))
    this.pending.add(tracked)
  }

  /** One writer call at a time, only once no extraction is pending, only for points whose line it would show. */
  private async writeMissing() {
    const writer = this.opts.writer
    if (!writer || this.writing || this.extracting.size) return
    const prepared = this.prepared
    const title = prepared.title
    const points = spokenPoints(prepared)
    const want = points.filter(sp => {
      const p = this.pointById(sp.point_id)!
      return !p.wording?.trim() && !scriptSourceOf(prepared, p) && !this.spoken.has(spokenKey(title, sp))
    })
    if (!want.length) return
    const known: Record<string, string> = {}
    for (const sp of points) {
      const line = pointLine(prepared, this.pointById(sp.point_id)!)
      if (line.source !== 'outline') known[sp.point_id] = line.text
    }
    this.writing = true
    let got: Record<string, string | null> | null = null
    try {
      got = await writer({ title, points, write: want.map(sp => sp.point_id), known })
    } catch (err) {
      this.opts.log?.(`[spoken] writer error: ${String(err)}`)
    }
    this.writing = false
    // Remember every point asked for, even when the call failed (no loop of retries); a changed point
    // has a new key, and a restart tries again (failures aren't cached on disk).
    for (const sp of want) this.spoken.set(spokenKey(title, sp), got?.[sp.point_id] ?? null)
    const n = want.filter(sp => got?.[sp.point_id]).length
    this.opts.log?.(`[spoken] ${this.talk_id}: ${n} of ${want.length} lines written${got ? '' : ' (writer failed; outline sentences stay)'}`)
    this.rebuild()
  }
}

export function toPrepResult(p: Prepared): PrepResult {
  return {
    v: CONTRACT_VERSION,
    type: 'prep_result',
    msg_id: msgId(),
    talk_id: p.talk_id,
    basis: p.basis,
    sections: p.sections.map(s => ({
      section_id: s.section_id,
      title: s.title,
      presenter_id: s.presenter_id,
      est_duration_s: s.est_duration_s,
      points: s.points.map(pt => {
        // The steady next line exactly as the lens would show it; none for a point the lens passes
        // (slide furniture) or a teammate's part.
        const line = !isWearerSection(p, s) || lineSkips(p, s, pt) ? null : pointLine(p, pt)
        return {
          point_id: pt.point_id,
          summary: pt.wording ?? `${pt.label} · ${pt.summary}`,
          details: usableDetails(pt).map(d => d.text),
          sources: pt.sources,
          ...(line ? { line: line.text, line_source: line.source } : {}),
        }
      }),
    })),
    unreadable: p.unreadable,
    applied_corrections: p.applied_corrections,
  }
}

export function toConflicts(p: Prepared): ConflictsReport {
  return {
    v: CONTRACT_VERSION,
    type: 'conflicts',
    msg_id: msgId(),
    talk_id: p.talk_id,
    basis: p.basis,
    // Every current disagreement, decided or not: the sources still disagree, and the phone and
    // bot show the decision beside it (with Change). A conflict leaves only when the sources agree.
    conflicts: p.conflicts.map(c => ({ conflict_id: c.conflict_id, subject: c.subject, options: c.options.map(o => ({ value: o.value, source: o.source })) })),
  }
}

/**
 * Remembers model extractions on disk by content (provider, model and units), so a restart gives
 * the same outline (and the same point IDs) without asking the model again. Raw points carry the
 * source's ID and revision, which are filled in from the request.
 */
export function cachedExtractor(dir: string, key: string, inner: Extractor, log: (l: string) => void = () => {}): Extractor {
  return async source => {
    const hash = createHash('sha256').update(JSON.stringify([key, source.format, source.units])).digest('hex').slice(0, 32)
    const file = join(dir, `extract-${hash}.json`)
    const fill = (points: RawPoint[]) => points.map(p => ({ ...p, point_id: undefined, source_id: source.source_id, revision: source.revision }))
    try {
      const points = JSON.parse(readFileSync(file, 'utf8')) as RawPoint[]
      log(`[prep] ${source.source_id} r${source.revision}: model extraction from cache`)
      return fill(points)
    } catch {
      // not cached yet
    }
    const points = await inner(source)
    if (points) {
      try {
        mkdirSync(dir, { recursive: true })
        writeFileSync(`${file}.tmp`, JSON.stringify(points))
        renameSync(`${file}.tmp`, file)
      } catch (err) {
        log(`[prep] couldn't cache an extraction: ${String(err)}`)
      }
    }
    return points
  }
}
