// The design canvas's fake laptop (notes-service) for the Rokid phone app: every answer the phone can ask
// for, as plain data shaped exactly like the real types (api.ts, contract/settings.ts). Each frame builds a
// fresh world with world(), a state may change it, and mock.ts answers fetch() from it.
// Fixture files derive variants with the builders below, e.g. world({ glasses: notConnected() }).
import type { CueKind } from '../contract/events'
import { DEFAULT_SETTINGS, presetSettings, type PresetName, type SubtextSettings } from '../contract/settings'
import type {
  Correction,
  GlassesDevice,
  GlassesEvent,
  GlassesRun,
  GlassesView,
  Health,
  PrepView,
  Presenter,
  SessionNotes,
  SessionReview,
  SessionSummary,
  SettingsDoc,
  SourceDetail,
  SourceRefView,
  SourceSummary,
  SourceUnit,
  Talk,
} from '../phone/api'

// ── the world ────────────────────────────────────────────────────────────────

export interface Teammate { user: number; name: string; recipient_presenter_id: string; status: 'active' | 'removed' | 'blocked'; paired_at: string }
export interface Invite { url: string; qr_svg?: string; expires_at: string }
export interface ReviewDoc { pending: boolean; simulated?: boolean; review?: SessionReview }

/** One request as the mock sees it. */
export interface MockRequest {
  method: string
  /** Path without the query; :params decoded in `params`. */
  path: string
  params: Record<string, string>
  query: URLSearchParams
  body: unknown
  world: ApiWorld
}
/** What a route answers: JSON with a status (default 200), a request that never answers, or a network failure. */
export type MockReply = { status?: number; body?: unknown; delayMs?: number } | 'hang' | 'offline'
/** An extra route, checked before the built-in ones. `path` uses :params, e.g. '/talks/:id/prep'.
 *  A function reply that returns undefined falls through to the next route. */
export interface MockRoute {
  method: string
  path: string
  reply: MockReply | ((req: MockRequest) => MockReply | undefined)
}

export interface ApiWorld {
  /** GET /health (no token). null: the laptop doesn't answer it. */
  health: Health | null
  /** Every request fails as if the laptop were unreachable. */
  offline: boolean
  /** Delay before every answer, ms. */
  latencyMs: number
  talks: Talk[]
  /** By talk_id. A talk without one gets an empty prep (assistant connected, nothing learned). */
  prep: Record<string, PrepView>
  /** By talk_id. Talk.sources (the count) is filled in from this. */
  sources: Record<string, SourceSummary[]>
  /** By source_id. */
  sourceDetails: Record<string, SourceDetail>
  /** By source_id: page/slide pictures (data URLs) by index (slide n is index n − 1). */
  pageImages: Record<string, string[]>
  /** By source_id: an uploaded Word file (base64). */
  sourceFiles: Record<string, { mime: string; data: string }>
  /** GET /glasses. null: 503. (For "can't reach the laptop" use `offline`.) */
  glasses: GlassesView | null
  /** By session_id: the lens messages notes-service mirrored (GET /talks/:id/glasses?since=N). */
  lensEvents: Record<string, GlassesEvent[]>
  /** By talk_id. Missing: the default settings, saved: false. */
  settings: Record<string, SettingsDoc>
  defaultSettings: SettingsDoc
  /** By talk_id. */
  sessions: Record<string, SessionSummary[]>
  /** By session_id. Also decides GlassesPoll.review_ready (present and not pending). */
  reviews: Record<string, ReviewDoc>
  /** By session_id. */
  notes: Record<string, SessionNotes>
  /** By talk_id. */
  teammates: Record<string, Teammate[]>
  /** By talk_id: the speaker's own Telegram link. */
  speaker: Record<string, { linked: boolean; name?: string }>
  notion: { configured: boolean }
  /** What POST /talks/:id/glasses/start does next: 'live' moves the run to live after 1.5 s (with a cue),
   *  'starting' leaves it waiting for the glasses. */
  afterStart: 'starting' | 'live'
  /** Overrides and extra routes, checked first, in order. */
  routes: MockRoute[]
  /** By talk_id: when this phone last opened the pitch (the home list's "Opened …" line and order). Written to
   *  localStorage `phone.opened` before mount (frame.ts), unless the state's own `storage` sets it. */
  opened: Record<string, string>
}

// ── fixed ids and times ─────────────────────────────────────────────────────

export const CAMPUS = 'talk-campus'
export const DECK = 'src-campus-deck'
export const MAYA = 'p-maya'
export const ABHI = 'p-abhi'
export const RUN_SESSION = 'sess-campus-live'
export const PAST_SESSION = 'sess-campus-2'
export const OLDER_SESSION = 'sess-campus-1'

const NOW = Date.now()
/** An ISO time `min` minutes ago. */
export const ago = (min: number) => new Date(NOW - min * 60_000).toISOString()
/** An ISO time `days` calendar days ago at a local clock time (so "yesterday" is yesterday at any hour). */
export const daysAgoAt = (days: number, hour: number, minute = 0) => {
  const d = new Date(NOW)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - days, hour, minute).toISOString()
}

// ── settings ────────────────────────────────────────────────────────────────

/** A SettingsDoc from a preset (null: DEFAULT_SETTINGS), optionally changed. */
export const settingsDoc = (preset: PresetName | null = 'standard', saved = true, change?: (s: SubtextSettings) => void): SettingsDoc => {
  const s = preset ? presetSettings(preset) : structuredClone(DEFAULT_SETTINGS)
  change?.(s)
  return { settings: s, saved }
}

// ── the glasses ─────────────────────────────────────────────────────────────

export const device = (over: Partial<GlassesDevice> = {}): GlassesDevice => ({ device_id: 'rokid-glasses-01', agent_version: 'rokid-1.1.0', settings_support: true, battery: 78, screen: { w: 480, h: 640 }, ...over })

/** Connected, nothing running (the base). */
export const glassesReady = (over: Partial<GlassesDevice> = {}): GlassesView => ({ link: 'connected', connected: true, device: device(over), seen_at: ago(0.05), run: null })
/** The cue server is up, the glasses haven't said hello. */
export const notConnected = (): GlassesView => ({ link: 'connected', connected: false, device: null, seen_at: ago(42), run: null })
/** notes-service can't reach speech-service ('off': none configured). */
export const cueServerOffline = (link: 'offline' | 'off' = 'offline'): GlassesView => ({ link, connected: false, device: null, seen_at: ago(42), run: null })
/** Glasses connected and running `talkId` (session RUN_SESSION). */
export const glassesRunning = (state: GlassesRun['state'] = 'live', talkId = CAMPUS, over: Partial<GlassesRun> = {}): GlassesView => ({
  ...glassesReady(),
  run: { talk_id: talkId, session_id: RUN_SESSION, state, started_at: ago(1.6), ...over },
})

let seq = 0
const msgId = () => `d-${++seq}`

/** Lens messages for a pitch that's live with one cue on the lens (and optionally a teammate note). */
export function liveCueEvents(
  sessionId = RUN_SESSION,
  cue: { label: string; text: string; kind?: CueKind; mate?: { name: string; text: string } } = { label: 'NEXT · SLIDE 4', text: 'Traction · 1,200 orders a week' },
): GlassesEvent[] {
  const base = Date.now() - 4000
  const msgs: Array<Record<string, unknown>> = [
    { v: 0, type: 'transcript_update', msg_id: msgId(), session_id: sessionId, utterance_id: 'u-live-1', text: 'So we built a dark store right on campus, and students deliver on e-bikes.', final: true, start_ms: 52_000, end_ms: 57_000, speaker: 'wearer', turn_id: 1 },
    { v: 0, type: 'pause_start', msg_id: msgId(), session_id: sessionId, pause_id: 'pz-live-1', at_ms: 58_000, turn_id: 1 },
    { v: 0, type: 'cue_show', msg_id: msgId(), session_id: sessionId, cue_id: 'c-live-1', kind: cue.kind ?? 'next', label: cue.label, text: cue.text, sources: [{ source_id: DECK, revision: 1, ref: 'slide 4' }], turn_id: 1, recipient_presenter_id: MAYA, priority: 5 },
  ]
  if (cue.mate)
    msgs.push({ v: 0, type: 'teammate_note', msg_id: msgId(), session_id: sessionId, note_id: 'tg-live-1', revision: 1, sender: { presenter_id: ABHI, name: cue.mate.name }, recipient_presenter_id: MAYA, text: cue.mate.text, sent_wall: new Date(base).toISOString() })
  return msgs.map((msg, i) => ({ seq: i + 1, at: new Date(base + i * 400).toISOString(), msg }))
}

// ── the deck ────────────────────────────────────────────────────────────────

export interface Slide { title: string; kicker: string; lines: string[] }
export const CAMPUS_SLIDES: Slide[] = [
  { kicker: 'Demo day · Fall 2026', title: 'Campus Crate', lines: ['Groceries and essentials to your dorm', 'in 20 minutes, by students, for students.'] },
  { kicker: 'Problem', title: 'Errands eat a student’s week', lines: ['3+ hours a week on grocery runs', 'Nearest supermarket: 2.4 miles away', '68% of first-years have no car'] },
  { kicker: 'Solution', title: 'A dark store on campus', lines: ['Student couriers on e-bikes', '20-minute delivery to any dorm', '$1.99 delivery fee, no minimum'] },
  { kicker: 'Traction', title: '1,200 orders a week', lines: ['4,100 students signed up in 10 weeks', '41% order again within 7 days', '$18 average basket'] },
  { kicker: 'Business model', title: '$4.10 contribution per order', lines: ['$1.99 fee + 22% margin on goods', 'Couriers paid per drop, $6.50 avg', 'Break-even at 2,000 orders a week'] },
  { kicker: 'Team', title: 'Built by students who ran out of milk', lines: ['Maya: CEO, ex-ops intern at a delivery startup', 'Abhi: CTO, built the courier app', '14 student couriers on payroll'] },
  { kicker: 'The ask', title: '$500K pre-seed', lines: ['Three more campuses by next fall', '1,000+ weekly orders today', 'Opening our second dark store in March'] },
  { kicker: 'Thank you', title: 'Campus Crate', lines: ['hello@campuscrate.example', 'Questions?'] },
]

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** A slide as a 16:9 picture (an SVG data URL), the way the phone shows an uploaded PDF's pages. */
export function slideImage(s: Slide, n: number, accent = '#ff6b35'): string {
  const cover = n === 1 || s.kicker === 'Thank you'
  const bg = cover ? accent : '#fbf8f3'
  const ink = cover ? '#ffffff' : '#1d1a16'
  const sub = cover ? 'rgba(255,255,255,0.85)' : '#5d564d'
  const lines = s.lines.map((l, i) => `<text x="96" y="${cover ? 430 + i * 52 : 400 + i * 64}" font-size="${cover ? 34 : 36}" fill="${sub}">${cover ? '' : '•  '}${esc(l)}</text>`).join('')
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720" viewBox="0 0 1280 720" font-family="Helvetica, Arial, sans-serif">
<rect width="1280" height="720" fill="${bg}"/>
${cover ? '' : `<rect x="96" y="120" width="72" height="8" rx="4" fill="${accent}"/>`}
<text x="96" y="${cover ? 250 : 190}" font-size="26" letter-spacing="3" fill="${cover ? 'rgba(255,255,255,0.8)' : accent}" font-weight="700">${esc(s.kicker.toUpperCase())}</text>
<text x="96" y="${cover ? 350 : 290}" font-size="${cover ? 96 : 64}" font-weight="700" fill="${ink}">${esc(s.title)}</text>
${lines}
<text x="1184" y="672" font-size="22" text-anchor="end" fill="${cover ? 'rgba(255,255,255,0.7)' : '#9a9187'}">${n}</text>
</svg>`
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
}

const slideText = (s: Slide) => [s.kicker, s.title, ...s.lines].join('\n')
export const slideUnits = (slides: Slide[]): SourceUnit[] => slides.map((s, i) => ({ ref: `slide ${i + 1}`, kind: 'slide', text: slideText(s), readable: true }))

/** A PDF deck as the phone sees it: its summary, its detail with pages, and the pictures. */
export function pdfSource(sourceId: string, name: string, slides: Slide[], opts: { revision?: number; minutesAgo?: number; accent?: string } = {}) {
  const revision = opts.revision ?? 1
  const updated_at = ago(opts.minutesAgo ?? 90)
  const images = slides.map((s, i) => slideImage(s, i + 1, opts.accent))
  const units = slideUnits(slides)
  const summary: SourceSummary = {
    source_id: sourceId,
    name,
    format: 'pdf',
    revision,
    units: units.length,
    unreadable: units.filter(u => !u.readable).length,
    preview: units[0]?.text.replace(/\n/g, ' ').slice(0, 140) ?? '',
    updated_at,
    cover: images[0] ?? null,
  }
  const detail: SourceDetail = { source_id: sourceId, name, format: 'pdf', revision, updated_at, units, pages: images.map((_, i) => i) }
  return { summary, detail, images }
}

// ── what it learned ─────────────────────────────────────────────────────────

const ref = (n: number, excerpt?: string): SourceRefView => ({ source_id: DECK, revision: 1, ref: `slide ${n}`, ...(excerpt ? { excerpt } : {}) })

export type PrepSection = NonNullable<PrepView['prep']>['sections'][number]
export type Conflict = PrepView['conflicts'][number]

export const CAMPUS_SECTIONS: PrepSection[] = [
  {
    section_id: 'sec-problem', title: 'Problem', presenter_id: MAYA, est_duration_s: 40,
    points: [
      { point_id: 'pt-errands', summary: 'Errands eat time · 3+ hours a week', details: ['3+ hours a week on grocery runs', 'Nearest supermarket is 2.4 miles away'], sources: [ref(2, '3+ hours a week on grocery runs')] },
      { point_id: 'pt-nocar', summary: 'No car · 68% of first-years', details: ['68% of first-years have no car'], sources: [ref(2, '68% of first-years have no car')] },
    ],
  },
  {
    section_id: 'sec-solution', title: 'Solution', presenter_id: MAYA, est_duration_s: 45,
    points: [
      { point_id: 'pt-darkstore', summary: 'Dark store on campus · 20-minute delivery', details: ['Student couriers on e-bikes', '20-minute delivery to any dorm'], sources: [ref(3, '20-minute delivery to any dorm')] },
      { point_id: 'pt-fee', summary: 'Pricing · $1.99 delivery, no minimum', details: ['$1.99 delivery fee, no minimum'], sources: [ref(3, '$1.99 delivery fee, no minimum')] },
    ],
  },
  {
    section_id: 'sec-traction', title: 'Traction', presenter_id: MAYA, est_duration_s: 45,
    points: [
      { point_id: 'pt-orders', summary: 'Orders · 1,200 a week', details: ['1,200 orders a week', '$18 average basket'], sources: [ref(4, '1,200 orders a week')] },
      { point_id: 'pt-signups', summary: 'Sign-ups · 4,100 students in 10 weeks', details: ['4,100 students signed up in 10 weeks', '41% order again within 7 days'], sources: [ref(4, '4,100 students signed up in 10 weeks')] },
    ],
  },
  {
    section_id: 'sec-model', title: 'Business model', presenter_id: ABHI, est_duration_s: 40,
    points: [
      { point_id: 'pt-unit', summary: 'Unit economics · $4.10 per order', details: ['$1.99 fee + 22% margin on goods', 'Couriers paid per drop, $6.50 average'], sources: [ref(5, '$4.10 contribution per order')] },
      { point_id: 'pt-breakeven', summary: 'Break-even · 2,000 orders a week', details: ['Break-even at 2,000 orders a week'], sources: [ref(5, 'Break-even at 2,000 orders a week')] },
    ],
  },
  {
    section_id: 'sec-team', title: 'Team', presenter_id: ABHI, est_duration_s: 35,
    points: [{ point_id: 'pt-team', summary: 'Founders · Maya runs ops, Abhi built the app', details: ['Maya: CEO, ex-ops intern at a delivery startup', 'Abhi: CTO, built the courier app', '14 student couriers on payroll'], sources: [ref(6, 'Abhi: CTO, built the courier app')] }],
  },
  {
    section_id: 'sec-ask', title: 'Ask', presenter_id: ABHI, est_duration_s: 35,
    points: [
      { point_id: 'pt-raise', summary: 'The ask · $500K pre-seed', details: ['$500K pre-seed', 'Three more campuses by next fall'], sources: [ref(7, '$500K pre-seed')] },
      { point_id: 'pt-store2', summary: 'Next · second dark store in March', details: ['Opening our second dark store in March'], sources: [ref(7, 'Opening our second dark store in March')] },
    ],
  },
]

/** The deck says 1,200 orders a week on slide 4 and 1,000+ on slide 7. */
export const ORDERS_CONFLICT: Conflict = {
  conflict_id: 'cf-orders',
  subject: 'Weekly orders',
  options: [
    { value: '1,200 orders a week', source: ref(4, '1,200 orders a week') },
    { value: '1,000+ weekly orders', source: ref(7, '1,000+ weekly orders today') },
  ],
  version: 1,
  decision: null,
}

/** Campus Crate's prep: six sections, a point or two each linked to its slide, one unsettled conflict. */
export function campusPrep(over: Partial<PrepView> = {}): PrepView {
  return { assistant: 'connected', pending: false, simulated: false, prep: { sections: structuredClone(CAMPUS_SECTIONS), unreadable: [] }, conflicts: [structuredClone(ORDERS_CONFLICT)], unresolved: 1, corrections: [], ...over }
}
/** The assistant is still reading the deck. */
export const prepPending = (over: Partial<PrepView> = {}): PrepView => ({ assistant: 'connected', pending: true, simulated: false, prep: null, conflicts: [], unresolved: 0, corrections: [], ...over })
/** Nothing uploaded, nothing learned. */
export const prepEmpty = (over: Partial<PrepView> = {}): PrepView => ({ assistant: 'connected', pending: false, simulated: false, prep: null, conflicts: [], unresolved: 0, corrections: [], ...over })
/** A decision on a conflict, for prep.corrections / conflict.decision. */
export const correction = (over: Partial<Correction> = {}): Correction => ({ correction_id: 'cr-1', conflict_id: 'cf-orders', point_id: null, resolution: 'use_option', option_index: 0, value: null, via: 'phone', version: 2, at: NOW - 60_000, status: 'in_use', ...over })

// ── talks ───────────────────────────────────────────────────────────────────

export const presenters = (): Presenter[] => [
  { presenter_id: MAYA, name: 'Maya', wears_glasses: true, sections: ['Problem', 'Solution', 'Traction'] },
  { presenter_id: ABHI, name: 'Abhi', wears_glasses: false, sections: ['Business model', 'Team', 'Ask'] },
]

export const campusTalk = (over: Partial<Talk> = {}): Talk => ({
  talk_id: CAMPUS,
  title: 'Campus Crate · demo day',
  created_at: ago(60 * 26),
  time_limit_s: 240,
  wearer_presenter_id: MAYA,
  presenters: presenters(),
  section_budgets: [
    { title: 'Problem', seconds: 40 },
    { title: 'Solution', seconds: 45 },
    { title: 'Traction', seconds: 45 },
    { title: 'Business model', seconds: 40 },
    { title: 'Team', seconds: 35 },
    { title: 'Ask', seconds: 35 },
  ],
  ...over,
})

const soloTalk = (talk_id: string, title: string, hoursAgo: number, limitMin: number | null, name = 'Maya'): Talk => ({
  talk_id,
  title,
  created_at: ago(60 * hoursAgo),
  time_limit_s: limitMin ? limitMin * 60 : null,
  wearer_presenter_id: `p-${talk_id}`,
  presenters: [{ presenter_id: `p-${talk_id}`, name, wears_glasses: true }],
})

/** The other pitches on the home list. */
export const OTHER_TALKS = {
  /** A deck uploaded, the assistant still reading it. */
  thesis: soloTalk('talk-thesis', 'Thesis defense · urban heat islands', 5, 15),
  /** Just made: no deck yet. */
  greengrid: soloTalk('talk-greengrid', 'GreenGrid · investor coffee', 1, 3),
  /** Ready, a small finished pitch. */
  club: soloTalk('talk-club', 'Robotics club · budget pitch', 72, 5),
}

const THESIS_SLIDES: Slide[] = [
  { kicker: 'Thesis defense', title: 'Urban heat islands', lines: ['Street trees and surface temperature', 'in three mid-size cities'] },
  { kicker: 'Question', title: 'How much do trees cool a block?', lines: ['Landsat surface temperature, 2015–2025', '1,840 city blocks'] },
  { kicker: 'Finding', title: '2.8 °C cooler', lines: ['Blocks above 30% canopy vs below 10%'] },
]
const CLUB_SLIDES: Slide[] = [
  { kicker: 'Robotics club', title: 'Budget pitch 2027', lines: ['Asking the student senate for $12,000'] },
  { kicker: 'Why', title: 'Regionals, then nationals', lines: ['3rd place at regionals last year', 'Parts cost up 40%'] },
]

// ── reviews ─────────────────────────────────────────────────────────────────

/** A full review of a Campus Crate run: transcript (with fillers and a gap), pacing, questions, misses. */
export function campusReview(sessionId = PAST_SESSION): SessionReview {
  const t = (id: string, s: number, e: number, text: string, speaker: 'wearer' | 'other' | 'uncertain' = 'wearer') => ({ utterance_id: id, start_ms: s * 1000, end_ms: e * 1000, speaker, text })
  return {
    session_id: sessionId,
    transcript: [
      t('u1', 1, 9, 'Hi everyone, I’m Maya, and this is Campus Crate. Um, so, quick question: who here has run out of milk at eleven at night?'),
      t('u2', 10, 24, 'Students spend more than three hours a week on errands. The nearest supermarket to our campus is two and a half miles away, and most first-years don’t have a car.'),
      t('u3', 25, 41, 'So we built a dark store right on campus. Student couriers on e-bikes deliver to any dorm in twenty minutes, for a dollar ninety-nine, no minimum.'),
      t('u4', 43, 66, 'And it’s working. Like, we’re doing twelve hundred orders a week, four thousand one hundred students signed up in ten weeks, and uh forty-one percent order again within a week.'),
      t('u5', 68, 92, 'I’ll hand it to Abhi for how we make money.'),
      t('u6', 93, 128, 'Thanks Maya. Every order makes us four dollars ten after the courier is paid. We break even at two thousand orders a week, which, um, we expect by spring.', 'other'),
      t('u7', 130, 150, 'The team is Maya, who ran ops at a delivery startup, me, I built the courier app, and fourteen student couriers.', 'other'),
      t('u8', 152, 176, 'We’re raising five hundred thousand to open three more campuses by next fall.', 'other'),
      t('u9', 190, 199, 'How do you stop a bigger app from just copying you?', 'uncertain'),
      t('u10', 200, 222, 'Our couriers are students who live in the dorms, so we get into buildings the big apps can’t, and we stock what students actually buy.'),
      t('u11', 224, 230, 'What’s your customer acquisition cost?', 'uncertain'),
    ],
    gaps: [{ from_ms: 177_000, to_ms: 189_000, reason: 'mic_stalled' }],
    review: {
      strengths: [
        { kind: 'figure', text: 'Said 1,200 orders a week (Orders) 2 s after the glasses showed it.', at_ms: 43_000, utterance_ids: ['u4'], sources: [ref(4)], point_id: 'pt-orders', section_id: 'sec-traction' },
        { kind: 'covered', text: 'Covered “Dark store on campus” right after the glasses showed it.', at_ms: 25_000, utterance_ids: ['u3'], sources: [ref(3)], point_id: 'pt-darkstore', section_id: 'sec-solution' },
        { kind: 'back_on_track', text: 'Went straight back to your talk after answering “How do you stop a bigger app from copying you?”.', at_ms: 222_000, utterance_ids: ['u10'], sources: [], question_id: 'q-copy' },
      ],
      pacing: [
        { section_id: 'sec-problem', title: 'Problem', planned_s: 40, actual_s: 24, status: 'spoken', ref: 'slide 2', source_id: DECK, start_ms: 1000, end_ms: 25_000 },
        { section_id: 'sec-solution', title: 'Solution', planned_s: 45, actual_s: 17, status: 'spoken', ref: 'slide 3', source_id: DECK, start_ms: 25_000, end_ms: 43_000 },
        { section_id: 'sec-traction', title: 'Traction', planned_s: 45, actual_s: 49, status: 'spoken', ref: 'slide 4', source_id: DECK, start_ms: 43_000, end_ms: 92_000 },
        { section_id: 'sec-model', title: 'Business model', planned_s: 40, actual_s: 36, status: 'spoken', ref: 'slide 5', source_id: DECK, presenter: 'Abhi', start_ms: 93_000, end_ms: 129_000 },
        { section_id: 'sec-team', title: 'Team', planned_s: 35, actual_s: 21, status: 'spoken', ref: 'slide 6', source_id: DECK, presenter: 'Abhi', start_ms: 130_000, end_ms: 151_000 },
        { section_id: 'sec-ask', title: 'Ask', planned_s: 35, actual_s: 25, status: 'spoken', ref: 'slide 7', source_id: DECK, presenter: 'Abhi', start_ms: 152_000, end_ms: 177_000 },
      ],
      answered_questions: [{ kind: 'answered', text: '“How do you stop a bigger app from copying you?” Asked 3:10, answered 3:20.', at_ms: 190_000, asked_ms: 190_000, answered_ms: 200_000, question_id: 'q-copy', utterance_ids: ['u9', 'u10'], sources: [ref(6)] }],
      open_questions: [{ kind: 'open', text: '“What’s your customer acquisition cost?” Not answered.', at_ms: 224_000, asked_ms: 224_000, utterance_ids: ['u11'], sources: [] }],
      missed_points: [
        { kind: 'figure_missing', text: 'You left out $18 average basket (Orders).', label: 'Orders', says: '$18 average basket', point_id: 'pt-orders', section_id: 'sec-traction', utterance_ids: [], sources: [ref(4, '$18 average basket')] },
        { kind: 'skipped', text: 'No car: 68% of first-years have no car.', label: 'No car', summary: '68% of first-years have no car.', point_id: 'pt-nocar', section_id: 'sec-problem', section_title: 'Problem', touched: true, utterance_ids: [], sources: [ref(2, '68% of first-years have no car')] },
      ],
      teammate_missed: [
        { kind: 'skipped', text: 'Next: The second dark store opens in March.', label: 'Next', summary: 'The second dark store opens in March.', presenter: 'Abhi', section_id: 'sec-ask', section_title: 'Ask', utterance_ids: [], sources: [ref(7, 'Opening our second dark store in March')] },
      ],
    },
  }
}

export const sessionNotes = (sessionId: string, talkId = CAMPUS, startedMinAgo = 60 * 20): SessionNotes => ({
  session: { session_id: sessionId, talk_id: talkId, state: 'ended', started_at: ago(startedMinAgo), ended_at: ago(startedMinAgo - 4) },
  notes: [{ note_id: 'tg-1', sender: 'Abhi', text: 'Slow down on traction', revision: 1, state: 'shown', created_at: ago(startedMinAgo - 1), revisions: [{ revision: 1, text: 'Slow down on traction' }] }],
})

// ── the base world ──────────────────────────────────────────────────────────

/** A fresh base world (nothing shared between calls), with top-level fields replaced by `over`. */
export function world(over: Partial<ApiWorld> = {}): ApiWorld {
  const deck = pdfSource(DECK, 'Campus Crate · demo day.pdf', CAMPUS_SLIDES)
  const thesis = pdfSource('src-thesis', 'Defense slides v3.pdf', THESIS_SLIDES, { minutesAgo: 20, accent: '#2f6fdb' })
  const club = pdfSource('src-club', 'Budget pitch.pdf', CLUB_SLIDES, { minutesAgo: 60 * 70, accent: '#7b3fe4' })
  const base: ApiWorld = {
    health: { ok: true, bot: 'subtext_notes_bot', polling: 'ok', apps: 1, telegram: 'ok', assistant: 'connected', assistant_simulated: false },
    offline: false,
    latencyMs: 0,
    talks: [campusTalk(), OTHER_TALKS.thesis, OTHER_TALKS.greengrid, OTHER_TALKS.club].map(t => structuredClone(t)),
    prep: {
      [CAMPUS]: campusPrep(),
      'talk-thesis': prepPending(),
      'talk-greengrid': prepEmpty(),
      'talk-club': prepEmpty({
        prep: {
          sections: [{ section_id: 'sec-why', title: 'Why', est_duration_s: 60, points: [{ point_id: 'pt-reg', summary: 'Regionals · 3rd place last year', details: ['3rd place at regionals last year'], sources: [{ source_id: 'src-club', revision: 1, ref: 'slide 2' }] }] }],
          unreadable: [],
        },
      }),
    },
    sources: { [CAMPUS]: [deck.summary], 'talk-thesis': [thesis.summary], 'talk-greengrid': [], 'talk-club': [club.summary] },
    sourceDetails: { [DECK]: deck.detail, 'src-thesis': thesis.detail, 'src-club': club.detail },
    pageImages: { [DECK]: deck.images, 'src-thesis': thesis.images, 'src-club': club.images },
    sourceFiles: {},
    glasses: glassesReady(),
    lensEvents: { [RUN_SESSION]: liveCueEvents() },
    settings: { [CAMPUS]: settingsDoc('standard') },
    // As notes-service answers before anyone saved defaults: the built-in Standard, saved: false.
    defaultSettings: settingsDoc('standard', false),
    sessions: {
      [CAMPUS]: [
        { session_id: PAST_SESSION, talk_id: CAMPUS, state: 'ended', started_at: ago(60 * 20), ended_at: ago(60 * 20 - 4), notes: 1, review: true },
        { session_id: OLDER_SESSION, talk_id: CAMPUS, state: 'ended', started_at: ago(60 * 25), ended_at: ago(60 * 25 - 5), notes: 0, review: true },
      ],
    },
    reviews: {
      [PAST_SESSION]: { pending: false, review: campusReview(PAST_SESSION) },
      [OLDER_SESSION]: { pending: false, review: campusReview(OLDER_SESSION) },
    },
    notes: {
      [PAST_SESSION]: sessionNotes(PAST_SESSION),
      [OLDER_SESSION]: { ...sessionNotes(OLDER_SESSION, CAMPUS, 60 * 25), notes: [] },
      [RUN_SESSION]: sessionNotes(RUN_SESSION, CAMPUS, 6),
    },
    teammates: { [CAMPUS]: [{ user: 5501, name: 'Abhi', recipient_presenter_id: MAYA, status: 'active', paired_at: ago(60 * 24) }] },
    speaker: { [CAMPUS]: { linked: true, name: 'Maya' } },
    notion: { configured: false },
    afterStart: 'live',
    routes: [],
    // Varied "Opened …" lines: today, yesterday, a date. GreenGrid was never opened here (made an hour ago): "Added today".
    opened: { [CAMPUS]: ago(12), 'talk-thesis': daysAgoAt(1, 18, 40), 'talk-club': daysAgoAt(4, 16, 5) },
  }
  return { ...base, ...over }
}

/** Only the Campus Crate pitch on the home list. */
export const onlyCampus = (w: ApiWorld): ApiWorld => ({ ...w, talks: w.talks.filter(t => t.talk_id === CAMPUS) })
/** A review for the live session, so the glasses live screen can open it after End. */
export const withLiveReview = (w: ApiWorld, pending = false): ApiWorld => ({ ...w, reviews: { ...w.reviews, [RUN_SESSION]: pending ? { pending: true } : { pending: false, review: campusReview(RUN_SESSION) } } })
