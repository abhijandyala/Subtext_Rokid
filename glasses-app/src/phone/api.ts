// The phone's client for our service's HTTP API (notes-service, T10 + section 3 P1).
import type { Connection } from './connection'

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly body: Record<string, unknown> | null = null,
  ) {
    super(message)
  }
}

export interface Presenter { presenter_id: string; name: string; wears_glasses: boolean; sections?: string[] }
export interface Talk { talk_id: string; title: string; created_at: string; time_limit_s: number | null; wearer_presenter_id: string | null; presenters: Presenter[]; sources?: number; section_budgets?: Array<{ title: string; seconds: number }> }
export interface SourceSummary { source_id: string; name: string; format: string; revision: number; units: number; unreadable: number; preview: string; updated_at: string; /** The first page as a picture (PDFs). */ cover?: string | null }
export interface SourceUnit { ref: string; kind: 'slide' | 'page' | 'paragraph' | 'speaker_notes'; text: string; readable: boolean }
export interface SourceDetail { source_id: string; name: string; format: string; revision: number; updated_at: string; units: SourceUnit[]; /** Pages or slides that have a picture (by number − 1): PDFs and PowerPoints. */ pages?: number[]; /** A Word file kept for the phone to lay out. */ file?: boolean }
export interface SourceRefView { source_id: string; revision: number; ref: string; excerpt?: string }
export interface PrepView {
  assistant: 'connected' | 'offline' | 'off'
  pending: boolean
  simulated: boolean
  prep: null | {
    sections: Array<{ section_id: string; title: string; presenter_id?: string; est_duration_s?: number; points: Array<{ point_id: string; summary: string; details: string[]; sources: SourceRefView[]; line?: string; line_source?: 'yours' | 'script' | 'written' | 'outline' }> }>
    unreadable: SourceRefView[]
  }
  conflicts: Array<{ conflict_id: string; subject: string; options: Array<{ value: string; source: SourceRefView }>; version: number; decision: Correction | null }>
  unresolved: number
  corrections: Correction[]
}
export interface Correction {
  correction_id: string
  conflict_id: string | null
  point_id: string | null
  resolution: 'use_option' | 'custom_value' | 'exclude'
  option_index: number | null
  value: string | null
  via: 'phone' | 'telegram'
  version: number
  at: number
  status: 'saved' | 'sent' | 'in_use' | 'replaced'
}
export interface SessionSummary { session_id: string; talk_id: string; state: 'live' | 'ended'; started_at: string; ended_at: string | null; notes: number; review: boolean }
export type ReviewKind = 'skipped' | 'figure_missing' | 'wrong' | 'answered' | 'open' | 'covered' | 'figure' | 'back_on_track'
/** Mirrors contract/events.ts ReviewItem. Every field after sources is optional: old reviews have none. */
export interface ReviewItem {
  text: string; at_ms?: number; utterance_ids: string[]; sources: SourceRefView[]
  kind?: ReviewKind; point_id?: string; section_id?: string; section_title?: string; label?: string; summary?: string; touched?: boolean
  said?: string; says?: string; repeat?: number; fixed_ms?: number; asked_ms?: number; answered_ms?: number; question_id?: string; presenter?: string
}
export interface PacingEntry { section_id: string; title: string; planned_s?: number; actual_s: number; ref?: string; source_id?: string; presenter?: string; start_ms?: number; end_ms?: number; qa_s?: number; status?: 'spoken' | 'skipped' | 'not_reached' }
export interface SessionReview {
  session_id: string
  transcript: Array<{ utterance_id: string; start_ms: number; end_ms: number; speaker: 'wearer' | 'other' | 'uncertain'; text: string }>
  gaps: Array<{ from_ms: number; to_ms: number; reason: string }>
  review: {
    strengths: ReviewItem[]
    pacing: PacingEntry[]
    answered_questions: ReviewItem[]
    open_questions: ReviewItem[]
    missed_points: ReviewItem[]
    teammate_missed?: ReviewItem[]
  }
}
export interface SessionNotes {
  session: { session_id: string; talk_id: string; state: 'live' | 'ended'; started_at: string; ended_at: string | null }
  notes: Array<{ note_id: string; sender: string; text: string; revision: number; state: string; created_at: string; revisions: Array<{ revision: number; text: string }> }>
}
/** The Rokid glasses as notes-service sees them (GET /glasses): its PrepLink to speech-service, the glasses
 *  that said device_hello there, and the pitch running on them. */
export interface GlassesDevice { device_id: string; agent_version: string; settings_support?: boolean; battery?: number; screen?: { w: number; h: number } }
export interface GlassesRun { talk_id: string; session_id: string; state: 'starting' | 'live' | 'ending' | 'ended' | 'idle'; started_at: string; error?: string }
export interface GlassesView {
  /** notes-service ↔ speech-service: 'off' when no cue server is configured. */
  link: 'connected' | 'offline' | 'off'
  connected: boolean
  device: GlassesDevice | null
  seen_at: string | number | null
  run: GlassesRun | null
}
/** One message speech-service sent the glasses, copied to notes-service, numbered per session. */
export interface GlassesEvent { seq: number; at: string | number; msg: Record<string, unknown> }
/** GET /talks/:id/glasses?since=N: the same, plus this talk's session and its lens messages after N. */
export interface GlassesPoll extends GlassesView { session_id: string | null; events: GlassesEvent[]; next: number; review_ready: boolean }
export interface SettingsDoc { settings: unknown; saved: boolean }

export interface Health { ok: boolean; bot: string; polling: string; apps: number; telegram: string; assistant: 'connected' | 'offline' | 'off'; assistant_simulated?: boolean | null }

export class PhoneApi {
  constructor(
    readonly conn: Connection,
    private readonly timeoutMs = 8000,
  ) {}

  async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const ctl = new AbortController()
    const t = setTimeout(() => ctl.abort(), this.timeoutMs)
    let res: Response
    try {
      res = await fetch(this.conn.service + path, {
        method,
        headers: { authorization: `Bearer ${this.conn.token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: ctl.signal,
      })
    } catch {
      throw new ApiError(0, 'Can’t reach Subtext’s server. Check your connection and try again.')
    } finally {
      clearTimeout(t)
    }
    if (res.status === 204) return null as T
    const json = (await res.json().catch(() => null)) as Record<string, unknown> | null
    if (!res.ok) throw new ApiError(res.status, res.status === 401 ? 'This phone’s setup link is no longer valid. Open a new one.' : String(json?.error ?? `Something went wrong (error ${res.status}). Try again.`), json)
    return json as T
  }

  /** Open endpoint (no token): is the service up, and is Adhvik's side connected? */
  async health(): Promise<Health | null> {
    try {
      const res = await fetch(`${this.conn.service}/health`)
      return (await res.json()) as Health
    } catch {
      return null
    }
  }

  talks = () => this.call<Talk[]>('GET', '/talks')
  talk = (id: string) => this.call<Talk>('GET', `/talks/${encodeURIComponent(id)}`)
  /** Deletes the talk and everything kept for it (409 while it runs). */
  deleteTalk = (id: string) => this.call<null>('DELETE', `/talks/${encodeURIComponent(id)}`)
  sources = (id: string) => this.call<SourceSummary[]>('GET', `/talks/${encodeURIComponent(id)}/sources`)
  source = (id: string, sid: string) => this.call<SourceDetail>('GET', `/talks/${encodeURIComponent(id)}/sources/${encodeURIComponent(sid)}`)
  /** A new source, or a new revision when `source_id` is an existing one. */
  /** A page's picture, for the phone only (the assistant never gets it). */
  putPage = (id: string, sid: string, idx: number, revision: number, image: string) =>
    this.call<null>('PUT', `/talks/${encodeURIComponent(id)}/sources/${encodeURIComponent(sid)}/pages/${idx}`, { revision, image })
  /** The uploaded Word file itself, for the phone to lay out (base64). */
  putFile = (id: string, sid: string, revision: number, mime: string, data: string) =>
    this.call<null>('PUT', `/talks/${encodeURIComponent(id)}/sources/${encodeURIComponent(sid)}/file`, { revision, mime, data })
  sourceFile = (id: string, sid: string) => this.call<{ mime: string; data: string }>('GET', `/talks/${encodeURIComponent(id)}/sources/${encodeURIComponent(sid)}/file`)
  pageImage = (id: string, sid: string, idx: number) => this.call<{ image: string }>('GET', `/talks/${encodeURIComponent(id)}/sources/${encodeURIComponent(sid)}/pages/${idx}`).then(r => r.image)
  putSource = (id: string, body: { source_id?: string; name: string; format: 'pdf' | 'text' | 'pptx' | 'docx'; units: SourceUnit[] }) =>
    this.call<{ source_id: string; revision: number; units: number }>('POST', `/talks/${encodeURIComponent(id)}/sources`, body)
  renameSource = (id: string, sid: string, name: string) => this.call<unknown>('PATCH', `/talks/${encodeURIComponent(id)}/sources/${encodeURIComponent(sid)}`, { name })
  removeSource = (id: string, sid: string) => this.call<null>('DELETE', `/talks/${encodeURIComponent(id)}/sources/${encodeURIComponent(sid)}`)
  prep = (id: string) => this.call<PrepView>('GET', `/talks/${encodeURIComponent(id)}/prep`)
  review = (sessionId: string) => this.call<{ pending: boolean; simulated?: boolean; review?: SessionReview }>('GET', `/sessions/${encodeURIComponent(sessionId)}/review`)
  sessionNotes = (sessionId: string) => this.call<SessionNotes>('GET', `/sessions/${encodeURIComponent(sessionId)}/notes`)
  sessions = (talkId: string) => this.call<SessionSummary[]>('GET', `/talks/${encodeURIComponent(talkId)}/sessions`)
  deleteSession = (sessionId: string) => this.call<null>('DELETE', `/sessions/${encodeURIComponent(sessionId)}`)
  sendProbe = (report: unknown) => this.call<null>('POST', '/probe', report)

  // Rokid: the phone runs the glasses through notes-service (docs/rokid/phone-app-plan.md section 6).
  glasses = () => this.call<GlassesView>('GET', '/glasses')
  talkGlasses = (id: string, since: number) => this.call<GlassesPoll>('GET', `/talks/${encodeURIComponent(id)}/glasses?since=${since}`)
  /** 409 {code: 'no_glasses' | 'busy'}, 503 {code: 'offline'}. */
  startGlasses = (id: string) => this.call<{ session_id: string }>('POST', `/talks/${encodeURIComponent(id)}/glasses/start`)
  endGlasses = (id: string) => this.call<{ session_id: string }>('POST', `/talks/${encodeURIComponent(id)}/glasses/end`)
  lensAction = (id: string, action: 'hide' | 'show') => this.call<null>('POST', `/talks/${encodeURIComponent(id)}/glasses/lens`, { action })
  talkSettings = (id: string) => this.call<SettingsDoc>('GET', `/talks/${encodeURIComponent(id)}/settings`)
  putTalkSettings = (id: string, settings: unknown) => this.call<SettingsDoc>('PUT', `/talks/${encodeURIComponent(id)}/settings`, { settings })
  /** The settings a new pitch starts on (saved: false until someone saved them: the built-in Standard). */
  getDefaultSettings = () => this.call<SettingsDoc>('GET', '/settings/default')
  putDefaultSettings = (settings: unknown) => this.call<SettingsDoc>('PUT', '/settings/default', { settings })
}
