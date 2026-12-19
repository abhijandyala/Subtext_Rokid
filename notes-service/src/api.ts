// T10: the phone's HTTP API (section 3 calls it; `npm run invite` is the dev
// stand-in). It invites, lists and removes teammates, hands the glasses app a
// per-talk relay token, and shows a session's notes. No Telegram code needed.
//
// Auth: `Authorization: Bearer <owner token>` (the speaker's phone). CORS only
// for the configured app origins. /health stays open and holds no secrets.
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Api } from 'grammy'
import QRCode from 'qrcode'
import { createInvite, inviteLink, INVITE_TTL_MS, removeTeammate } from './pairing.ts'
import { prepView, type PrepLink } from './prep.ts'
import { GlassesFail, type GlassesRelay } from './glasses.ts'
import { createPage, debriefBlocks, factsBlocks, NotionError, type NotionConfig } from './notion.ts'
import { createSpeakerInvite, type SpeakerBot } from './speaker-bot.ts'
import { SOURCE_FORMATS, UNIT_KINDS, type Resolution, type SourceFormat, type SourceUnit, type Store, type UnitKind } from './store.ts'

export const APP_TOKEN_TTL_MS = 12 * 60 * 60 * 1000
const MAX_BODY = 16 * 1024
/** A deck's text (P2) or a full review is much bigger than a request. */
const MAX_BIG_BODY = 4 * 1024 * 1024
/** One page picture as a data: URL (a phone-sized JPEG is ~100–300 KB). */
const MAX_PAGE_IMAGE = 1_500_000
/** A kept Word file: up to 10 MB, as base64. */
const MAX_FILE_BASE64 = Math.ceil((10 * 1024 * 1024) / 3) * 4
const MAX_FILE_BODY = MAX_FILE_BASE64 + 4096
const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
const MAX_UNITS = 1000
const MAX_UNIT_TEXT = 20_000

export interface ApiOptions {
  store: Store
  api: Pick<Api, 'sendMessage'>
  ownerToken: string
  botUsername: () => string
  corsOrigins: string[]
  log: (line: string) => void
  /** Section 3: relays prep to Adhvik's service (P1). */
  prep: PrepLink
  /** Section 4: the speaker's Telegram link and conflict cards. */
  speaker?: SpeakerBot
  /** P13: the speech service's HTTP address (from NOTES_PREP_URL), for spoken corrections. */
  speechHttp?: string | null
  /** Rokid Step 3: the speech service's token (NOTES_PREP_TOKEN), sent as a Bearer header. */
  speechToken?: string
  /** P12: Save to Notion, when configured. */
  notion?: NotionConfig | null
  /** Phone app plan §6: Start, End and the lens mirror for the Rokid glasses, and per-pitch settings. */
  glasses: GlassesRelay
}

class HttpFail extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** For the phone to branch on (e.g. 'offline', 'no_glasses', 'busy'); the message is for people. */
    readonly code?: string,
  ) {
    super(message)
  }
}

/** Returns true if it handled the request. */
export function phoneApi(opts: ApiOptions) {
  const { store, log } = opts
  const { glasses } = opts
  const routes: Array<[string, RegExp, (m: RegExpMatchArray, body: Record<string, unknown>, query: URLSearchParams) => Promise<[number, unknown]> | [number, unknown]]> = [
    // Section 3 creates talks; until then the demo talk is seeded at boot.
    [
      'PUT',
      /^\/talks\/([\w.:-]{1,64})$/,
      (m, b) => {
        const title = str(b.title, 'title', 120)
        const presenters = Array.isArray(b.presenters) ? b.presenters : []
        const timeLimit = b.time_limit_s === undefined || b.time_limit_s === null ? null : Number(b.time_limit_s)
        if (timeLimit !== null && !(Number.isInteger(timeLimit) && timeLimit >= 30 && timeLimit <= 4 * 3600)) throw new HttpFail(400, 'time_limit_s must be whole seconds between 30 and 14400, or null')
        // Presenter IDs are unique across talks: never move (or silently skip) one that belongs to another talk.
        for (const p of presenters as Array<Record<string, unknown>>) {
          const other = store.getPresenter(str(p.presenter_id, 'presenter_id', 64))
          if (other && other.talk_id !== m[1]) throw new HttpFail(409, `${other.presenter_id} already presents in ${other.talk_id}; presenter IDs are unique across talks`)
        }
        // P6: budgets for named outline sections. The rest share what's left (the assistant fills them).
        let budgets: Array<{ title: string; seconds: number }> | undefined
        if (b.section_budgets !== undefined) {
          if (!Array.isArray(b.section_budgets) || b.section_budgets.length > 50) bad('section_budgets must be a list of up to 50 {title, seconds}')
          budgets = (b.section_budgets as Array<Record<string, unknown>>).map((x, i) => {
            const seconds = Number(x?.seconds)
            if (!Number.isInteger(seconds) || seconds < 5 || seconds > 3600) bad(`section_budgets[${i}].seconds must be whole seconds between 5 and 3600`)
            return { title: str(x.title, `section_budgets[${i}].title`, 80), seconds }
          })
          if (budgets.length && timeLimit === null) bad('section budgets need a time limit')
          if (timeLimit !== null && budgets.reduce((a, x) => a + x.seconds, 0) > timeLimit) bad('the section budgets add up to more than the time limit')
        }
        const talk = store.tx(() => {
          const t = store.upsertTalk(m[1], title)
          for (const p of presenters as Array<Record<string, unknown>>) {
            const sections = p.sections === undefined ? [] : Array.isArray(p.sections) && p.sections.length <= 50 ? p.sections.map((x, i) => str(x, `sections[${i}]`, 80)) : bad('sections must be a list of up to 50 names')
            store.upsertPresenter({ presenter_id: str(p.presenter_id, 'presenter_id', 64), talk_id: t.talk_id, name: str(p.name, 'name', 40), wears_glasses: p.wears_glasses === true, sections })
          }
          const team = store.listPresenters(t.talk_id)
          const wearer = b.wearer_presenter_id === undefined ? (store.getTalk(t.talk_id)!.wearer_presenter_id ?? team.find(p => p.wears_glasses)?.presenter_id ?? null) : b.wearer_presenter_id === null ? null : str(b.wearer_presenter_id, 'wearer_presenter_id', 64)
          if (wearer !== null && !team.some(p => p.presenter_id === wearer)) throw new HttpFail(400, `${wearer} doesn't present in this talk`)
          store.setTalkPlan(t.talk_id, { time_limit_s: timeLimit, wearer_presenter_id: wearer, section_budgets: budgets })
          return t
        })
        opts.prep.talkChanged(talk.talk_id)
        return [200, talkOut(talk.talk_id)]
      },
    ],
    ['GET', /^\/talks\/([\w.:-]{1,64})$/, m => (talkOr404(m[1]), [200, talkOut(m[1])])],
    // Delete a talk from the phone: the assistant forgets its material first, then everything kept for it goes.
    [
      'DELETE',
      /^\/talks\/([\w.:-]{1,64})$/,
      async m => {
        talkOr404(m[1])
        const sessions = store.listSessions(m[1])
        if (sessions.some(s => store.isRunning(s) || glasses.runsSession(s.session_id))) throw new HttpFail(409, 'this talk is running: end it first')
        if (store.speakerLink(m[1])) await opts.speaker?.unlinkFromPhone(m[1]).catch(() => false)
        for (const s of store.listSources(m[1])) if (store.removeSource(s.source_id)) opts.prep.sourceChanged(s.source_id)
        const r = store.deleteTalk(m[1])
        if (r === 'live') throw new HttpFail(409, 'this talk is running: end it first')
        glasses.forgetSettings(m[1])
        log(`[api] talk ${m[1]} deleted`)
        return [204, null]
      },
    ],
    // ── section 3 (P1): the talk list, material, prep, corrections, review ──
    ['GET', /^\/talks$/, () => [200, store.listTalks().map(t => ({ ...talkOut(t.talk_id), sources: store.listSources(t.talk_id).length }))]],
    [
      'GET',
      /^\/talks\/([\w.:-]{1,64})\/sources$/,
      m => {
        talkOr404(m[1])
        return [
          200,
          store.listSources(m[1]).map(s => {
            const units = store.units(s.source_id, s.revision)
            return { ...s, created_at: iso(s.created_at), updated_at: iso(s.updated_at), units: units.length, unreadable: units.filter(u => !u.readable).length, preview: units.find(u => u.readable && u.text.trim())?.text.slice(0, 240) ?? '', cover: store.pageImage(s.source_id, s.revision, 0) ?? null }
          }),
        ]
      },
    ],
    [
      'POST',
      /^\/talks\/([\w.:-]{1,64})\/sources$/,
      (m, b) => {
        talkOr404(m[1])
        const sourceId = b.source_id === undefined ? `src-${randomUUID().slice(0, 8)}` : str(b.source_id, 'source_id', 64)
        if (!/^[\w.:-]+$/.test(sourceId)) throw new HttpFail(400, 'source_id may use letters, digits, _ . : -')
        const existing = store.getSource(sourceId)
        if (existing && existing.talk_id !== m[1]) throw new HttpFail(409, `${sourceId} belongs to another talk`)
        const format = str(b.format, 'format', 10) as SourceFormat
        if (!SOURCE_FORMATS.includes(format)) throw new HttpFail(400, `format must be one of ${SOURCE_FORMATS.join(', ')}`)
        if (!Array.isArray(b.units) || !b.units.length || b.units.length > MAX_UNITS) throw new HttpFail(400, `units must be a list of 1–${MAX_UNITS}`)
        const units: SourceUnit[] = (b.units as Array<Record<string, unknown>>).map((u, i) => {
          const kind = str(u.kind, `units[${i}].kind`, 20) as UnitKind
          if (!UNIT_KINDS.includes(kind)) throw new HttpFail(400, `units[${i}].kind must be one of ${UNIT_KINDS.join(', ')}`)
          if (typeof u.text !== 'string' || u.text.length > MAX_UNIT_TEXT) throw new HttpFail(400, `units[${i}].text must be text up to ${MAX_UNIT_TEXT} characters`)
          if (typeof u.readable !== 'boolean') throw new HttpFail(400, `units[${i}].readable must be true or false`)
          return { ref: str(u.ref, `units[${i}].ref`, 40), kind, text: u.text, readable: u.readable }
        })
        const src = store.putSource({ source_id: sourceId, talk_id: m[1], name: str(b.name ?? existing?.name, 'name', 120), format, units })
        opts.prep.sourceChanged(src.source_id)
        log(`[api] source ${src.source_id} r${src.revision} for ${m[1]} (${units.length} units)`)
        return [existing ? 200 : 201, { ...src, created_at: iso(src.created_at), updated_at: iso(src.updated_at), units: units.length }]
      },
    ],
    [
      'GET',
      /^\/talks\/([\w.:-]{1,64})\/sources\/([\w.:-]{1,64})$/,
      m => {
        const s = sourceOr404(m[1], m[2])
        return [200, { ...s, created_at: iso(s.created_at), updated_at: iso(s.updated_at), units: store.units(s.source_id, s.revision), pages: store.pagesWithImages(s.source_id, s.revision), file: store.hasFile(s.source_id, s.revision) }]
      },
    ],
    // A page as a picture (P1): the phone draws a PDF's pages when it reads them, so the speaker sees what they
    // uploaded. Stored for the phone only; the assistant gets text.
    [
      'PUT',
      /^\/talks\/([\w.:-]{1,64})\/sources\/([\w.:-]{1,64})\/pages\/(\d{1,4})$/,
      (m, b) => {
        const s = sourceOr404(m[1], m[2])
        const idx = Number(m[3])
        if (b.revision !== s.revision) throw new HttpFail(409, `revision ${String(b.revision)} isn’t the current one (${s.revision})`)
        if (idx >= MAX_UNITS) throw new HttpFail(400, 'no such page')
        if (typeof b.image !== 'string' || b.image.length > MAX_PAGE_IMAGE || !/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/.test(b.image)) throw new HttpFail(400, `image must be a JPEG, PNG or WebP data URL up to ${MAX_PAGE_IMAGE} characters`)
        store.putPage(s.source_id, s.revision, idx, b.image)
        return [204, null]
      },
    ],
    // The uploaded file itself, for the phone to lay out (Word documents). Never sent to the assistant.
    [
      'PUT',
      /^\/talks\/([\w.:-]{1,64})\/sources\/([\w.:-]{1,64})\/file$/,
      (m, b) => {
        const s = sourceOr404(m[1], m[2])
        if (b.revision !== s.revision) throw new HttpFail(409, `revision ${String(b.revision)} isn’t the current one (${s.revision})`)
        if (b.mime !== DOCX_MIME) throw new HttpFail(400, 'only Word (.docx) files are kept')
        if (typeof b.data !== 'string' || b.data.length > MAX_FILE_BASE64 || !/^[A-Za-z0-9+/]+=*$/.test(b.data)) throw new HttpFail(400, `data must be base64, up to ${MAX_FILE_BASE64} characters`)
        store.putFile(s.source_id, s.revision, b.mime, b.data)
        return [204, null]
      },
    ],
    [
      'GET',
      /^\/talks\/([\w.:-]{1,64})\/sources\/([\w.:-]{1,64})\/file$/,
      m => {
        const s = sourceOr404(m[1], m[2])
        const f = store.file(s.source_id, s.revision)
        if (!f) throw new HttpFail(404, 'no file kept for this source')
        return [200, f]
      },
    ],
    [
      'GET',
      /^\/talks\/([\w.:-]{1,64})\/sources\/([\w.:-]{1,64})\/pages\/(\d{1,4})$/,
      m => {
        const s = sourceOr404(m[1], m[2])
        const image = store.pageImage(s.source_id, s.revision, Number(m[3]))
        if (!image) throw new HttpFail(404, 'no picture for this page')
        return [200, { image }]
      },
    ],
    [
      'PATCH',
      /^\/talks\/([\w.:-]{1,64})\/sources\/([\w.:-]{1,64})$/,
      (m, b) => {
        sourceOr404(m[1], m[2])
        store.renameSource(m[2], str(b.name, 'name', 120))
        return [200, { ...store.getSource(m[2]) }]
      },
    ],
    [
      'DELETE',
      /^\/talks\/([\w.:-]{1,64})\/sources\/([\w.:-]{1,64})$/,
      m => {
        const s = sourceOr404(m[1], m[2])
        if (!s.active) throw new HttpFail(404, 'already removed')
        store.removeSource(m[2])
        opts.prep.sourceChanged(m[2])
        log(`[api] source ${m[2]} removed from ${m[1]}`)
        return [204, null]
      },
    ],
    ['GET', /^\/talks\/([\w.:-]{1,64})\/prep$/, m => (talkOr404(m[1]), [200, prepView(store, m[1], opts.prep.state)])],
    [
      'GET',
      /^\/talks\/([\w.:-]{1,64})\/sessions$/,
      m => (
        talkOr404(m[1]),
        [200, store.listSessions(m[1]).map(s => ({ ...s, started_at: iso(s.started_at), ended_at: s.ended_at === null ? null : iso(s.ended_at) }))]
      ),
    ],
    [
      'POST',
      /^\/talks\/([\w.:-]{1,64})\/corrections$/,
      (m, b) => {
        const talk = talkOr404(m[1])
        const conflictId = b.conflict_id === undefined ? null : str(b.conflict_id, 'conflict_id', 80)
        const pointId = b.point_id === undefined ? null : str(b.point_id, 'point_id', 80)
        if (!conflictId === !pointId) throw new HttpFail(400, 'give conflict_id or point_id (one of them)')
        const resolution = str(b.resolution, 'resolution', 20) as Resolution
        if (!['use_option', 'custom_value', 'exclude'].includes(resolution)) throw new HttpFail(400, 'resolution must be use_option, custom_value or exclude')
        const optionIndex = resolution === 'use_option' ? Number(b.option_index) : null
        if (optionIndex !== null && !(Number.isInteger(optionIndex) && optionIndex >= 0 && optionIndex < 20)) throw new HttpFail(400, 'option_index is needed for use_option')
        const value = resolution === 'custom_value' ? str(b.value, 'value', 200) : null
        const seen = Number(b.version)
        if (!Number.isInteger(seen) || seen < 0) throw new HttpFail(400, 'version must be the number of decisions you saw (0 for none)')
        // The phone is the speaker: their decision is authored by the wearer (P5; section 4 adds Telegram).
        const author = talk.wearer_presenter_id ?? store.listPresenters(m[1])[0]?.presenter_id
        if (!author) throw new HttpFail(400, 'add a presenter to this talk first')
        const r = store.addCorrection({ correction_id: `cor-${randomUUID().slice(0, 12)}`, talk_id: m[1], conflict_id: conflictId, point_id: pointId, resolution, option_index: optionIndex, value, author_presenter_id: author, via: 'phone', seenVersion: seen })
        if (!r.ok) return [409, { error: 'this was decided again meanwhile: refresh', latest: r.latest ?? null }]
        opts.prep.correctionAdded(r.correction)
        log(`[api] correction ${r.correction.correction_id} v${r.correction.version} for ${m[1]}`)
        return [201, prepView(store, m[1], opts.prep.state).corrections.find(c => c.correction_id === r.correction.correction_id)]
      },
    ],
    [
      'GET',
      /^\/sessions\/([\w.:-]{1,64})\/review$/,
      m => {
        if (!store.getSession(m[1])) throw new HttpFail(404, 'unknown session')
        const r = store.getReview(m[1])
        return [200, r ? { pending: false, simulated: r.simulated, received_at: iso(r.at), review: r.body } : { pending: true }]
      },
    ],
    [
      'PUT',
      /^\/sessions\/([\w.:-]{1,64})\/review$/,
      (m, b) => {
        // The app forwards Adhvik's session_review when it arrives on the live socket (contract §4).
        if (!store.getSession(m[1])) throw new HttpFail(404, 'unknown session')
        if (b.type !== 'session_review' || b.session_id !== m[1]) throw new HttpFail(400, 'body must be the session_review message for this session')
        store.putReview(m[1], b, b.simulated === true)
        return [204, null]
      },
    ],
    // ── phone app plan §6: run the Rokid glasses from the phone ──
    ['GET', /^\/glasses$/, () => [200, glasses.view()]],
    [
      'GET',
      /^\/talks\/([\w.:-]{1,64})\/glasses$/,
      (m, _b, q) => {
        talkOr404(m[1])
        const since = Number(q.get('since') ?? 0)
        return [200, glasses.talkView(m[1], Number.isInteger(since) && since > 0 ? since : 0)]
      },
    ],
    ['POST', /^\/talks\/([\w.:-]{1,64})\/glasses\/start$/, m => (talkOr404(m[1]), [200, viaGlasses(() => glasses.start(m[1]))])],
    ['POST', /^\/talks\/([\w.:-]{1,64})\/glasses\/end$/, m => (talkOr404(m[1]), [200, viaGlasses(() => glasses.end(m[1]))])],
    [
      'POST',
      /^\/talks\/([\w.:-]{1,64})\/glasses\/lens$/,
      (m, b) => {
        talkOr404(m[1])
        if (b.action !== 'hide' && b.action !== 'show') bad('action must be hide or show')
        viaGlasses(() => glasses.lens(m[1], b.action as 'hide' | 'show'))
        return [204, null]
      },
    ],
    ['GET', /^\/talks\/([\w.:-]{1,64})\/settings$/, m => (talkOr404(m[1]), [200, glasses.settingsFor(m[1])])],
    ['PUT', /^\/talks\/([\w.:-]{1,64})\/settings$/, (m, b) => (talkOr404(m[1]), [200, glasses.saveSettings(m[1], settingsBody(b))])],
    ['GET', /^\/settings\/default$/, () => [200, glasses.defaultSettings()]],
    ['PUT', /^\/settings\/default$/, (_m, b) => [200, glasses.saveDefaultSettings(settingsBody(b))]],
    // P0: what the phone's WebView can do, so it can be read from the laptop.
    ['POST', /^\/probe$/, (_m, b) => (store.setKv('probe_report', JSON.stringify({ ...b, received_at: new Date().toISOString() })), [204, null])],
    ['GET', /^\/probe$/, () => [200, JSON.parse(store.getKv('probe_report') ?? 'null')]],
    [
      'POST',
      /^\/talks\/([\w.:-]{1,64})\/invites$/,
      async (m, b) => {
        talkOr404(m[1])
        const recipient = str(b.recipient, 'recipient', 64)
        const minutes = b.minutes === undefined ? INVITE_TTL_MS / 60_000 : Number(b.minutes)
        if (!(minutes > 0 && minutes <= 60)) throw new HttpFail(400, 'minutes must be between 0 and 60')
        let invite
        try {
          invite = createInvite(store, { talk_id: m[1], recipient_presenter_id: recipient, display_name: b.name === undefined ? null : str(b.name, 'name', 40), ttlMs: minutes * 60_000 })
        } catch (err) {
          throw new HttpFail(400, err instanceof Error ? err.message : 'bad invite')
        }
        log(`[api] invite for ${m[1]} → ${recipient}`)
        const url = inviteLink(opts.botUsername(), invite.token)
        // P6: the QR as SVG, so the phone needs no QR code of its own.
        const qr_svg = await QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' })
        return [201, { url, token: invite.token, expires_at: new Date(invite.expires_at).toISOString(), qr_svg }]
      },
    ],
    // ── P12: Save to Notion, only when the speaker presses it ──
    ['GET', /^\/notion$/, () => [200, { configured: !!opts.notion }]],
    [
      'POST',
      /^\/sessions\/([\w.:-]{1,64})\/notion$/,
      async m => {
        const session = store.getSession(m[1])
        if (!session) throw new HttpFail(404, 'This pitch isn’t on the server any more.')
        const review = store.getReview(m[1])
        if (!review) throw new HttpFail(409, 'The review isn’t ready yet.')
        const title = `Pitch review · ${store.getTalk(session.talk_id)?.title ?? session.talk_id} · ${new Date(session.started_at).toISOString().slice(0, 16).replace('T', ' ')}`
        const duration_ms = session.ended_at === null ? undefined : session.ended_at - session.started_at
        const page = await toNotion(title, debriefBlocks(review.body, store.listNotes(m[1]), { duration_ms }))
        log(`[api] debrief for ${m[1]} saved to Notion`)
        return [201, page]
      },
    ],
    [
      'POST',
      /^\/talks\/([\w.:-]{1,64})\/notion\/facts$/,
      async m => {
        const talk = talkOr404(m[1])
        const view = prepView(store, m[1], opts.prep.state)
        const latest = new Map<string, (typeof view.corrections)[number]>()
        for (const c of view.corrections) if (c.status !== 'replaced') latest.set(c.target, c)
        const points = new Map(((view.prep?.sections as Array<{ points: Array<{ point_id: string; summary: string }> }> | undefined) ?? []).flatMap(s => s.points.map(pt => [pt.point_id, pt.summary] as const)))
        const conflicts = new Map((view.conflicts as unknown as Array<{ conflict_id: string; subject: string; options: Array<{ value: string }> }>).map(k => [k.conflict_id, k]))
        const facts = [...latest.values()].map(c => {
          const k = c.conflict_id ? conflicts.get(c.conflict_id) : undefined
          const decision = c.resolution === 'exclude' ? 'not used' : c.resolution === 'custom_value' ? `${c.value} (your value)` : (k?.options[c.option_index ?? -1]?.value ?? `option ${(c.option_index ?? 0) + 1}`)
          const what = c.conflict_id ? (k?.subject ?? c.conflict_id) : (points.get(c.point_id ?? '') ?? 'An outline point')
          return { what, decision, where: `${c.via === 'telegram' ? 'decided in Telegram' : 'decided on the phone'}, ${c.status.replace('_', ' ')}` }
        })
        const page = await toNotion(`Decided facts · ${talk.title}`, factsBlocks(facts))
        log(`[api] ${facts.length} decided facts for ${m[1]} saved to Notion`)
        return [201, page]
      },
    ],
    // ── P13: a spoken correction. The clip goes to the speech service to be heard and matched to the
    // conflict's options; nothing is saved: the phone reads the proposal back, and Confirm saves it
    // through /corrections like any decision. The audio isn't kept or logged.
    [
      'POST',
      /^\/talks\/([\w.:-]{1,64})\/conflicts\/([\w.:-]{1,80})\/voice$/,
      async (m, b) => {
        talkOr404(m[1])
        const k = (prepView(store, m[1], opts.prep.state).conflicts as Array<Record<string, any>>).find(c => String(c.conflict_id) === m[2])
        if (!k) throw new HttpFail(404, 'unknown conflict (or the material changed): refresh')
        if (!opts.speechHttp) throw new HttpFail(503, 'no speech service is set up (NOTES_PREP_URL)')
        const audio = str(b.audio_base64, 'audio_base64', 4 * 1024 * 1024)
        const res = await fetch(`${opts.speechHttp}/v0/voice-correction`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...(opts.speechToken ? { authorization: `Bearer ${opts.speechToken}` } : {}) },
          body: JSON.stringify({ audio_base64: audio, mime: typeof b.mime === 'string' ? b.mime.slice(0, 60) : '', options: (k.options as Array<{ value: string }>).map(o => o.value) }),
          signal: AbortSignal.timeout(20_000),
        }).catch(() => null)
        if (!res) throw new HttpFail(502, 'the speech service didn’t answer')
        const out = (await res.json().catch(() => ({}))) as { transcript?: string; proposal?: unknown; error?: string }
        if (!res.ok) throw new HttpFail(res.status === 503 ? 503 : 502, out.error ?? `speech service ${res.status}`)
        log(`[api] spoken correction for ${m[1]} conflict ${m[2]}: ${(out.transcript ?? '').length} chars heard`)
        return [200, { heard: out.transcript ?? '', proposal: out.proposal ?? null, version: k.version }]
      },
    ],
    // ── section 4 (Q0): link the speaker's own Telegram for prep conflicts ──
    [
      'POST',
      /^\/talks\/([\w.:-]{1,64})\/speaker-invite$/,
      m => {
        talkOr404(m[1])
        let invite
        try {
          invite = createSpeakerInvite(store, m[1])
        } catch (err) {
          throw new HttpFail(400, err instanceof Error ? err.message : 'bad speaker link')
        }
        log(`[api] speaker link for ${m[1]}`)
        return [201, { url: inviteLink(opts.botUsername(), invite.token), expires_at: new Date(invite.expires_at).toISOString() }]
      },
    ],
    [
      'GET',
      /^\/talks\/([\w.:-]{1,64})\/speaker$/,
      m => {
        talkOr404(m[1])
        const l = store.speakerLink(m[1])
        return [200, l ? { linked: true, name: l.name, presenter_id: l.presenter_id, linked_at: iso(l.linked_at) } : { linked: false }]
      },
    ],
    [
      'DELETE',
      /^\/talks\/([\w.:-]{1,64})\/speaker$/,
      async m => {
        talkOr404(m[1])
        if (!(await opts.speaker?.unlinkFromPhone(m[1]))) throw new HttpFail(404, 'no speaker is linked for this talk')
        log(`[api] speaker unlinked from ${m[1]}`)
        return [204, null]
      },
    ],
    [
      'GET',
      /^\/talks\/([\w.:-]{1,64})\/teammates$/,
      m => {
        talkOr404(m[1])
        return [
          200,
          store.listPairings(m[1]).map(p => ({
            user: p.telegram_user_id,
            name: p.display_name,
            recipient_presenter_id: p.recipient_presenter_id,
            status: p.revoked_at === null ? 'active' : p.revoked_reason === 'blocked' ? 'blocked' : 'removed',
            paired_at: new Date(p.paired_at).toISOString(),
          })),
        ]
      },
    ],
    [
      'DELETE',
      /^\/talks\/([\w.:-]{1,64})\/teammates\/(\d{1,16})$/,
      async m => {
        talkOr404(m[1])
        const pairing = store.activePairing(Number(m[2]))
        if (!pairing || pairing.talk_id !== m[1]) throw new HttpFail(404, 'no active teammate with that id in this talk')
        await removeTeammate(opts.api, store, pairing.telegram_user_id)
        log(`[api] teammate ${m[2]} removed from ${m[1]}`)
        return [204, null]
      },
    ],
    [
      'POST',
      /^\/talks\/([\w.:-]{1,64})\/app-token$/,
      m => {
        talkOr404(m[1])
        const token = randomBytes(24).toString('base64url')
        const expires = store.issueAppToken(token, m[1], APP_TOKEN_TTL_MS)
        return [201, { app_token: token, expires_at: new Date(expires).toISOString() }]
      },
    ],
    [
      'GET',
      /^\/sessions\/([\w.:-]{1,64})\/notes$/,
      m => {
        const session = store.getSession(m[1])
        if (!session) throw new HttpFail(404, 'unknown session')
        return [
          200,
          {
            session: { ...session, started_at: iso(session.started_at), ended_at: session.ended_at === null ? null : iso(session.ended_at) },
            notes: store.listNotes(m[1]).map(n => ({
              note_id: n.note_id,
              sender: n.sender_name,
              recipient_presenter_id: n.recipient_presenter_id,
              revision: n.revision,
              text: n.text,
              state: n.state,
              created_at: iso(n.created_at),
              revisions: store.revisions(n.note_id).map(r => ({ revision: r.revision, text: r.text, at: iso(r.at) })),
              log: store.events(n.note_id).map(e => ({ revision: e.revision, state: e.state, source: e.source, at: iso(e.at) })),
            })),
          },
        ]
      },
    ],
    [
      'DELETE',
      /^\/sessions\/([\w.:-]{1,64})$/,
      m => {
        // A pitch the glasses still run is never deleted, however old (the 6 h abandoned rule is for the database only).
        if (glasses.runsSession(m[1])) throw new HttpFail(409, 'This pitch is still running. End it on the glasses first.')
        const r = store.deleteSession(m[1])
        if (r === 'unknown') throw new HttpFail(404, 'unknown session')
        if (r === 'live') throw new HttpFail(409, 'This pitch is still running. End it on the glasses first.')
        log(`[api] session ${m[1]} deleted`)
        return [204, null]
      },
    ],
  ]

  function talkOr404(talkId: string) {
    const t = store.getTalk(talkId)
    if (!t) throw new HttpFail(404, 'unknown talk')
    return { ...t, created_at: iso(t.created_at) }
  }
  async function toNotion(title: string, blocks: ReturnType<typeof debriefBlocks>) {
    if (!opts.notion) throw new HttpFail(503, 'Notion isn’t connected yet.')
    try {
      return await createPage(opts.notion, title, blocks)
    } catch (err) {
      throw new HttpFail(502, err instanceof NotionError ? err.message : 'Couldn’t save to Notion.')
    }
  }
  function talkOut(talkId: string) {
    return { ...talkOr404(talkId), presenters: store.listPresenters(talkId) }
  }
  function sourceOr404(talkId: string, sourceId: string) {
    talkOr404(talkId)
    const s = store.getSource(sourceId)
    if (!s || s.talk_id !== talkId) throw new HttpFail(404, 'unknown source')
    return s
  }
  function bad(message: string): never {
    throw new HttpFail(400, message)
  }
  function viaGlasses<T>(fn: () => T): T {
    try {
      return fn()
    } catch (err) {
      throw err instanceof GlassesFail ? new HttpFail(err.status, err.message, err.code) : err
    }
  }
  function settingsBody(b: Record<string, unknown>) {
    if (!b.settings || typeof b.settings !== 'object' || Array.isArray(b.settings)) bad('settings must be an object')
    return b.settings
  }

  return async function handle(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
    const [path, search = ''] = (req.url ?? '').split('?')
    const matching = routes.filter(([, re]) => re.test(path))
    if (!matching.length) return false
    const origin = req.headers.origin
    if (origin && opts.corsOrigins.includes(origin)) {
      res.setHeader('access-control-allow-origin', origin)
      res.setHeader('vary', 'origin')
      res.setHeader('access-control-allow-headers', 'authorization, content-type')
      res.setHeader('access-control-allow-methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS')
    }
    if (req.method === 'OPTIONS') return void res.writeHead(origin && opts.corsOrigins.includes(origin) ? 204 : 403).end(), true
    const send = (status: number, body: unknown) => {
      if (status === 204) return void res.writeHead(204).end()
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
    }
    try {
      if (origin && !opts.corsOrigins.includes(origin)) throw new HttpFail(403, 'origin not allowed')
      if (!bearerOk(req.headers.authorization, opts.ownerToken)) throw new HttpFail(401, 'missing or bad owner token')
      const route = matching.find(([method]) => method === req.method)
      if (!route) throw new HttpFail(405, 'method not allowed')
      const big = /\/sources$|\/review$|^\/probe$|\/voice$|\/pages\/\d+$/.test(path)
      const limit = /\/sources\/[^/]+\/file$/.test(path) ? MAX_FILE_BODY : big ? MAX_BIG_BODY : MAX_BODY
      const body = req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH' ? await readBody(req, limit) : {}
      const [status, out] = await route[2](path.match(route[1])!, body, new URLSearchParams(search))
      send(status, out)
    } catch (err) {
      const status = err instanceof HttpFail ? err.status : 500
      if (status === 500) log(`[api] ${req.method} ${path} failed: ${err instanceof Error ? err.message : String(err)}`)
      send(status, err instanceof HttpFail ? { error: err.message, ...(err.code ? { code: err.code } : {}) } : { error: 'internal error' })
    }
    return true
  }
}

function bearerOk(header: string | undefined, token: string) {
  const given = Buffer.from(header?.startsWith('Bearer ') ? header.slice(7) : '')
  const want = Buffer.from(token)
  return given.length === want.length && timingSafeEqual(given, want)
}

async function readBody(req: IncomingMessage, max: number): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const c of req) {
    size += (c as Buffer).length
    if (size > max) throw new HttpFail(413, 'body too large')
    chunks.push(c as Buffer)
  }
  if (!size) return {}
  try {
    const v = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error()
    return v as Record<string, unknown>
  } catch {
    throw new HttpFail(400, 'body must be a JSON object')
  }
}

function str(v: unknown, name: string, max: number): string {
  if (typeof v !== 'string' || !v.trim() || v.length > max) throw new HttpFail(400, `${name} must be a string of 1–${max} characters`)
  return v.trim()
}

const iso = (ms: number) => new Date(ms).toISOString()
