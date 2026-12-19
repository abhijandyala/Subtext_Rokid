// T1: everything the notes service knows, in one SQLite file (node:sqlite, no
// native module). Every write is idempotent: replaying the same Telegram update
// or the same app report changes nothing the second time.
import { createHash } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { canMove, canRevise, isNoteState, type NoteState, type StateSource } from './states.ts'

const SCHEMA_V1 = `
CREATE TABLE talks (
  talk_id     TEXT PRIMARY KEY,
  title       TEXT NOT NULL,
  created_at  INTEGER NOT NULL
);
CREATE TABLE presenters (
  presenter_id  TEXT PRIMARY KEY,
  talk_id       TEXT NOT NULL REFERENCES talks(talk_id),
  name          TEXT NOT NULL,
  wears_glasses INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE invites (
  token                  TEXT PRIMARY KEY,
  talk_id                TEXT NOT NULL REFERENCES talks(talk_id),
  recipient_presenter_id TEXT NOT NULL REFERENCES presenters(presenter_id),
  sender_presenter_id    TEXT REFERENCES presenters(presenter_id),
  display_name           TEXT,
  created_at             INTEGER NOT NULL,
  expires_at             INTEGER NOT NULL,
  used_at                INTEGER,
  used_by                INTEGER,
  revoked_at             INTEGER
);
CREATE TABLE pairings (
  telegram_user_id       INTEGER PRIMARY KEY,
  chat_id                INTEGER NOT NULL,
  talk_id                TEXT NOT NULL REFERENCES talks(talk_id),
  display_name           TEXT NOT NULL,
  recipient_presenter_id TEXT NOT NULL REFERENCES presenters(presenter_id),
  invite_token           TEXT REFERENCES invites(token),
  paired_at              INTEGER NOT NULL,
  revoked_at             INTEGER,
  revoked_reason         TEXT
);
CREATE TABLE sessions (
  session_id  TEXT PRIMARY KEY,
  talk_id     TEXT NOT NULL REFERENCES talks(talk_id),
  state       TEXT NOT NULL CHECK (state IN ('live', 'ended')),
  started_at  INTEGER NOT NULL,
  ended_at    INTEGER
);
CREATE TABLE notes (
  note_id                TEXT PRIMARY KEY,
  session_id             TEXT NOT NULL REFERENCES sessions(session_id),
  chat_id                INTEGER NOT NULL,
  message_id             INTEGER NOT NULL,
  sender_user_id         INTEGER NOT NULL,
  sender_name            TEXT NOT NULL,
  recipient_presenter_id TEXT NOT NULL REFERENCES presenters(presenter_id),
  revision               INTEGER NOT NULL,
  text                   TEXT NOT NULL,
  state                  TEXT NOT NULL,
  status_message_id      INTEGER,
  created_at             INTEGER NOT NULL,
  updated_at             INTEGER NOT NULL,
  UNIQUE (chat_id, message_id)
);
CREATE INDEX notes_by_session ON notes(session_id);
CREATE TABLE note_revisions (
  note_id   TEXT NOT NULL REFERENCES notes(note_id),
  revision  INTEGER NOT NULL,
  text      TEXT NOT NULL,
  at        INTEGER NOT NULL,
  PRIMARY KEY (note_id, revision)
);
CREATE TABLE delivery_events (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  note_id   TEXT NOT NULL REFERENCES notes(note_id),
  revision  INTEGER NOT NULL,
  state     TEXT NOT NULL,
  at        INTEGER NOT NULL,
  source    TEXT NOT NULL
);
CREATE INDEX events_by_note ON delivery_events(note_id);
CREATE TABLE processed_updates (
  update_id  INTEGER PRIMARY KEY,
  at         INTEGER NOT NULL
);
CREATE TABLE kv (
  key    TEXT PRIMARY KEY,
  value  TEXT NOT NULL
);
`
// T9: glasses-app tokens are per talk, stored hashed, and expire.
const SCHEMA_V2 = `
CREATE TABLE app_tokens (
  token_hash  TEXT PRIMARY KEY,
  talk_id     TEXT NOT NULL REFERENCES talks(talk_id),
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL,
  revoked_at  INTEGER
);
`
// Section 3 (P1): the talk itself. Material is stored as text units (the phone
// extracts them; files never leave the device), every source revision is kept,
// corrections are versioned per conflict or point, and the latest results from
// Adhvik's service (prep, conflicts, review) are kept as received.
const SCHEMA_V3 = `
ALTER TABLE talks ADD COLUMN time_limit_s INTEGER;
ALTER TABLE talks ADD COLUMN wearer_presenter_id TEXT;
ALTER TABLE presenters ADD COLUMN sections TEXT NOT NULL DEFAULT '[]';
CREATE TABLE sources (
  source_id   TEXT PRIMARY KEY,
  talk_id     TEXT NOT NULL REFERENCES talks(talk_id),
  name        TEXT NOT NULL,
  format      TEXT NOT NULL,
  revision    INTEGER NOT NULL,
  active      INTEGER NOT NULL DEFAULT 1,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);
CREATE INDEX sources_by_talk ON sources(talk_id);
CREATE TABLE source_units (
  source_id  TEXT NOT NULL REFERENCES sources(source_id),
  revision   INTEGER NOT NULL,
  idx        INTEGER NOT NULL,
  ref        TEXT NOT NULL,
  kind       TEXT NOT NULL,
  text       TEXT NOT NULL,
  readable   INTEGER NOT NULL,
  PRIMARY KEY (source_id, revision, idx)
);
CREATE TABLE corrections (
  correction_id        TEXT PRIMARY KEY,
  talk_id              TEXT NOT NULL REFERENCES talks(talk_id),
  target               TEXT NOT NULL,
  conflict_id          TEXT,
  point_id             TEXT,
  resolution           TEXT NOT NULL CHECK (resolution IN ('use_option', 'custom_value', 'exclude')),
  option_index         INTEGER,
  value                TEXT,
  author_presenter_id  TEXT NOT NULL,
  via                  TEXT NOT NULL CHECK (via IN ('phone', 'telegram')),
  version              INTEGER NOT NULL,
  at                   INTEGER NOT NULL,
  sent_at              INTEGER,
  UNIQUE (talk_id, target, version)
);
CREATE TABLE prep_inbox (
  talk_id    TEXT NOT NULL REFERENCES talks(talk_id),
  type       TEXT NOT NULL CHECK (type IN ('prep_result', 'conflicts')),
  body       TEXT NOT NULL,
  simulated  INTEGER NOT NULL,
  at         INTEGER NOT NULL,
  PRIMARY KEY (talk_id, type)
);
CREATE TABLE reviews (
  session_id  TEXT PRIMARY KEY REFERENCES sessions(session_id),
  body        TEXT NOT NULL,
  simulated   INTEGER NOT NULL,
  at          INTEGER NOT NULL
);
`
// Section 4: the speaker's Telegram. Speaker links are separate from teammate
// pairings (one account may be both). One active speaker per talk. A conflict
// card is one bot message per conflict; buttons carry its short numeric handle.
const SCHEMA_V4 = `
CREATE TABLE speaker_invites (
  token         TEXT PRIMARY KEY,
  talk_id       TEXT NOT NULL REFERENCES talks(talk_id),
  presenter_id  TEXT NOT NULL,
  created_at    INTEGER NOT NULL,
  expires_at    INTEGER NOT NULL,
  used_at       INTEGER,
  used_by       INTEGER,
  revoked_at    INTEGER
);
CREATE TABLE speaker_links (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  talk_id           TEXT NOT NULL REFERENCES talks(talk_id),
  presenter_id      TEXT NOT NULL,
  telegram_user_id  INTEGER NOT NULL,
  chat_id           INTEGER NOT NULL,
  name              TEXT NOT NULL,
  linked_at         INTEGER NOT NULL,
  revoked_at        INTEGER,
  revoked_reason    TEXT
);
CREATE UNIQUE INDEX one_speaker_per_talk ON speaker_links(talk_id) WHERE revoked_at IS NULL;
CREATE TABLE conflict_cards (
  handle       INTEGER PRIMARY KEY AUTOINCREMENT,
  talk_id      TEXT NOT NULL REFERENCES talks(talk_id),
  conflict_id  TEXT NOT NULL,
  chat_id      INTEGER NOT NULL,
  message_id   INTEGER,
  created_at   INTEGER NOT NULL,
  closed_at    INTEGER
);
CREATE INDEX conflict_cards_by_talk ON conflict_cards(talk_id, conflict_id);
`
// Section 3 P6: the speaker's own section budgets (seconds), by outline section title.
const SCHEMA_V5 = `ALTER TABLE talks ADD COLUMN section_budgets TEXT NOT NULL DEFAULT '[]';`
// What the speaker uploaded, as pictures (a PDF's pages, drawn on the phone), so they can see it's the right
// file. Only for the phone: never sent to the assistant. Only the current revision's pages are kept.
const SCHEMA_V6 = `
CREATE TABLE source_pages (
  source_id  TEXT NOT NULL REFERENCES sources(source_id),
  revision   INTEGER NOT NULL,
  idx        INTEGER NOT NULL,
  image      TEXT NOT NULL,
  PRIMARY KEY (source_id, revision, idx)
);`
// The uploaded file itself, where the phone draws it when shown (Word: its pages are laid out on the phone).
// Phone only, current revision only; the assistant gets text.
const SCHEMA_V7 = `
CREATE TABLE source_files (
  source_id  TEXT NOT NULL REFERENCES sources(source_id),
  revision   INTEGER NOT NULL,
  mime       TEXT NOT NULL,
  data       TEXT NOT NULL,
  PRIMARY KEY (source_id, revision)
);`
const MIGRATIONS = [SCHEMA_V1, SCHEMA_V2, SCHEMA_V3, SCHEMA_V4, SCHEMA_V5, SCHEMA_V6, SCHEMA_V7]
export const TABLES = [
  'talks',
  'presenters',
  'invites',
  'pairings',
  'sessions',
  'notes',
  'note_revisions',
  'delivery_events',
  'processed_updates',
  'kv',
  'app_tokens',
  'sources',
  'source_units',
  'source_pages',
  'source_files',
  'corrections',
  'prep_inbox',
  'reviews',
  'speaker_invites',
  'speaker_links',
  'conflict_cards',
] as const
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex')

export interface SectionBudget { title: string; seconds: number }
export interface Talk { talk_id: string; title: string; created_at: number; time_limit_s: number | null; wearer_presenter_id: string | null; section_budgets: SectionBudget[] }
type TalkRow = Omit<Talk, 'section_budgets'> & { section_budgets: string }
const talkOf = (r: TalkRow): Talk => ({ ...r, section_budgets: JSON.parse(r.section_budgets || '[]') as SectionBudget[] })
export interface Presenter { presenter_id: string; talk_id: string; name: string; wears_glasses: boolean; sections?: string[] }

// ── section 3: material, corrections and results ─────────────────────────────
export const SOURCE_FORMATS = ['pdf', 'text', 'pptx', 'docx'] as const
export const UNIT_KINDS = ['slide', 'page', 'paragraph', 'speaker_notes'] as const
export type SourceFormat = (typeof SOURCE_FORMATS)[number]
export type UnitKind = (typeof UNIT_KINDS)[number]
export interface Source { source_id: string; talk_id: string; name: string; format: SourceFormat; revision: number; active: boolean; created_at: number; updated_at: number }
export interface SourceUnit { ref: string; kind: UnitKind; text: string; readable: boolean }
export type Resolution = 'use_option' | 'custom_value' | 'exclude'
export interface Correction {
  correction_id: string
  talk_id: string
  /** What it decides: `conflict:<id>` or `point:<id>`. One version chain per target. */
  target: string
  conflict_id: string | null
  point_id: string | null
  resolution: Resolution
  option_index: number | null
  value: string | null
  author_presenter_id: string
  via: 'phone' | 'telegram'
  version: number
  at: number
  sent_at: number | null
}
export interface SpeakerInvite { token: string; talk_id: string; presenter_id: string; created_at: number; expires_at: number; used_at: number | null; used_by: number | null; revoked_at: number | null }
export interface SpeakerLink { id: number; talk_id: string; presenter_id: string; telegram_user_id: number; chat_id: number; name: string; linked_at: number; revoked_at: number | null; revoked_reason: string | null }
export interface ConflictCard { handle: number; talk_id: string; conflict_id: string; chat_id: number; message_id: number | null; created_at: number; closed_at: number | null }
export interface Inbox { body: Record<string, unknown>; simulated: boolean; at: number }
export interface Invite {
  token: string
  talk_id: string
  recipient_presenter_id: string
  sender_presenter_id: string | null
  display_name: string | null
  created_at: number
  expires_at: number
  used_at: number | null
  used_by: number | null
  revoked_at: number | null
}
export interface Pairing {
  telegram_user_id: number
  chat_id: number
  talk_id: string
  display_name: string
  recipient_presenter_id: string
  invite_token: string | null
  paired_at: number
  revoked_at: number | null
  revoked_reason: string | null
}
export interface Session { session_id: string; talk_id: string; state: 'live' | 'ended'; started_at: number; ended_at: number | null }
export interface Note {
  note_id: string
  session_id: string
  chat_id: number
  message_id: number
  sender_user_id: number
  sender_name: string
  recipient_presenter_id: string
  revision: number
  text: string
  state: NoteState
  status_message_id: number | null
  created_at: number
  updated_at: number
}
export interface DeliveryEvent { id: number; note_id: string; revision: number; state: NoteState; at: number; source: StateSource }
export interface Revision { note_id: string; revision: number; text: string; at: number }

type PresenterRow = Omit<Presenter, 'wears_glasses' | 'sections'> & { wears_glasses: number; sections: string }
const presenterOf = (r: PresenterRow): Presenter => ({ ...r, wears_glasses: r.wears_glasses === 1, sections: JSON.parse(r.sections) as string[] })
type SourceRow = Omit<Source, 'active'> & { active: number }
const sourceOf = (r: SourceRow): Source => ({ ...r, active: r.active === 1 })

/**
 * A live session that started longer ago than this was abandoned (never ended): the phone
 * stops calling it running, and it can be deleted. Keep in step with ABANDONED_AFTER_MS in
 * glasses-app/src/phone/review.ts.
 */
export const ABANDONED_AFTER_MS = 6 * 3_600_000

/** Our note ID: one Telegram message is one note, whatever happens to it later. */
export const noteIdFor = (chatId: number, messageId: number) => `tg-${chatId}-${messageId}`

export class Store {
  readonly db: DatabaseSync

  constructor(
    readonly path: string,
    private readonly now: () => number = Date.now,
  ) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
    this.db = new DatabaseSync(path)
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 2000;')
    this.migrate()
  }

  close() {
    if (this.db.isOpen) this.db.close()
  }

  private migrate() {
    const version = (this.db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version
    for (let v = version; v < MIGRATIONS.length; v++) {
      this.tx(() => {
        this.db.exec(MIGRATIONS[v])
        this.db.exec(`PRAGMA user_version = ${v + 1}`)
      })
    }
  }

  /** Run `fn` atomically. Nested calls join the outer transaction. */
  tx<T>(fn: () => T): T {
    if (this.db.isTransaction) return fn()
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const out = fn()
      this.db.exec('COMMIT')
      return out
    } catch (err) {
      this.db.exec('ROLLBACK')
      throw err
    }
  }

  private run(sql: string, ...params: SQLInputValue[]) {
    return this.db.prepare(sql).run(...params)
  }
  private one<T>(sql: string, ...params: SQLInputValue[]): T | undefined {
    return this.db.prepare(sql).get(...params) as T | undefined
  }
  private all<T>(sql: string, ...params: SQLInputValue[]): T[] {
    return this.db.prepare(sql).all(...params) as T[]
  }

  counts(): Record<(typeof TABLES)[number], number> {
    return Object.fromEntries(TABLES.map(t => [t, (this.one<{ n: number }>(`SELECT count(*) AS n FROM ${t}`) ?? { n: 0 }).n])) as Record<
      (typeof TABLES)[number],
      number
    >
  }

  // ── key/value: poll offset, which bot owns this database ──────────────────
  getKv(key: string): string | undefined {
    return this.one<{ value: string }>('SELECT value FROM kv WHERE key = ?', key)?.value
  }
  setKv(key: string, value: string) {
    this.run('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, value)
  }
  deleteKv(key: string) {
    this.run('DELETE FROM kv WHERE key = ?', key)
  }

  // ── Telegram updates ───────────────────────────────────────────────────────
  /**
   * Claim an update before handling it. Returns false if it was seen before,
   * so the caller does nothing: no rows, no sends. Handling is at most once.
   */
  claimUpdate(updateId: number): boolean {
    return this.run('INSERT OR IGNORE INTO processed_updates (update_id, at) VALUES (?, ?)', updateId, this.now()).changes === 1
  }

  // ── talks and presenters (the phone owns these; T10) ──────────────────────
  upsertTalk(talkId: string, title: string): Talk {
    this.run('INSERT INTO talks (talk_id, title, created_at) VALUES (?, ?, ?) ON CONFLICT(talk_id) DO UPDATE SET title = excluded.title', talkId, title, this.now())
    return this.getTalk(talkId)!
  }
  getTalk(talkId: string): Talk | undefined {
    const r = this.one<TalkRow>('SELECT * FROM talks WHERE talk_id = ?', talkId)
    return r && talkOf(r)
  }
  /** Section 3: optional time limit and the wearer (must present in this talk). */
  setTalkPlan(talkId: string, plan: { time_limit_s: number | null; wearer_presenter_id: string | null; section_budgets?: SectionBudget[] }) {
    this.run('UPDATE talks SET time_limit_s = ?, wearer_presenter_id = ? WHERE talk_id = ?', plan.time_limit_s, plan.wearer_presenter_id, talkId)
    // No limit, no budgets (and no lateness).
    if (plan.section_budgets !== undefined || plan.time_limit_s === null) this.run('UPDATE talks SET section_budgets = ? WHERE talk_id = ?', JSON.stringify(plan.time_limit_s === null ? [] : (plan.section_budgets ?? [])), talkId)
  }
  listTalks(): Talk[] {
    return this.all<TalkRow>('SELECT * FROM talks ORDER BY created_at DESC, talk_id').map(talkOf)
  }
  upsertPresenter(p: Presenter): Presenter {
    this.run(
      `INSERT INTO presenters (presenter_id, talk_id, name, wears_glasses, sections) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(presenter_id) DO UPDATE SET name = excluded.name, wears_glasses = excluded.wears_glasses, sections = excluded.sections
       WHERE presenters.talk_id = excluded.talk_id`,
      p.presenter_id,
      p.talk_id,
      p.name,
      p.wears_glasses ? 1 : 0,
      JSON.stringify(p.sections ?? []),
    )
    return this.getPresenter(p.presenter_id)!
  }
  getPresenter(presenterId: string): Presenter | undefined {
    const row = this.one<PresenterRow>('SELECT * FROM presenters WHERE presenter_id = ?', presenterId)
    return row && presenterOf(row)
  }
  listPresenters(talkId: string): Presenter[] {
    return this.all<PresenterRow>('SELECT * FROM presenters WHERE talk_id = ? ORDER BY presenter_id', talkId).map(presenterOf)
  }

  // ── invites (T2) ───────────────────────────────────────────────────────────
  insertInvite(i: Omit<Invite, 'used_at' | 'used_by' | 'revoked_at'>) {
    this.run(
      `INSERT INTO invites (token, talk_id, recipient_presenter_id, sender_presenter_id, display_name, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      i.token,
      i.talk_id,
      i.recipient_presenter_id,
      i.sender_presenter_id,
      i.display_name,
      i.created_at,
      i.expires_at,
    )
  }
  getInvite(token: string): Invite | undefined {
    return this.one<Invite>('SELECT * FROM invites WHERE token = ?', token)
  }
  /** Single use: true only for the first caller. */
  useInvite(token: string, telegramUserId: number): boolean {
    return this.run('UPDATE invites SET used_at = ?, used_by = ? WHERE token = ? AND used_at IS NULL AND revoked_at IS NULL', this.now(), telegramUserId, token).changes === 1
  }
  revokeInvite(token: string) {
    this.run('UPDATE invites SET revoked_at = ? WHERE token = ? AND revoked_at IS NULL', this.now(), token)
  }

  // ── pairings (T2): one active talk per Telegram user ───────────────────────
  pair(p: Omit<Pairing, 'paired_at' | 'revoked_at' | 'revoked_reason'>): Pairing {
    this.run(
      `INSERT INTO pairings (telegram_user_id, chat_id, talk_id, display_name, recipient_presenter_id, invite_token, paired_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(telegram_user_id) DO UPDATE SET chat_id = excluded.chat_id, talk_id = excluded.talk_id,
         display_name = excluded.display_name, recipient_presenter_id = excluded.recipient_presenter_id,
         invite_token = excluded.invite_token, paired_at = excluded.paired_at, revoked_at = NULL, revoked_reason = NULL`,
      p.telegram_user_id,
      p.chat_id,
      p.talk_id,
      p.display_name,
      p.recipient_presenter_id,
      p.invite_token,
      this.now(),
    )
    return this.getPairing(p.telegram_user_id)!
  }
  getPairing(telegramUserId: number): Pairing | undefined {
    return this.one<Pairing>('SELECT * FROM pairings WHERE telegram_user_id = ?', telegramUserId)
  }
  /** The pairing only if it is still active. */
  activePairing(telegramUserId: number): Pairing | undefined {
    return this.one<Pairing>('SELECT * FROM pairings WHERE telegram_user_id = ? AND revoked_at IS NULL', telegramUserId)
  }
  revokePairing(telegramUserId: number, reason: string): boolean {
    return this.run('UPDATE pairings SET revoked_at = ?, revoked_reason = ? WHERE telegram_user_id = ? AND revoked_at IS NULL', this.now(), reason, telegramUserId).changes === 1
  }
  listPairings(talkId: string): Pairing[] {
    return this.all<Pairing>('SELECT * FROM pairings WHERE talk_id = ? ORDER BY paired_at', talkId)
  }

  // ── sessions, mirrored from the glasses app (T4) ───────────────────────────
  startSession(sessionId: string, talkId: string): Session {
    this.run('INSERT OR IGNORE INTO sessions (session_id, talk_id, state, started_at) VALUES (?, ?, ?, ?)', sessionId, talkId, 'live', this.now())
    return this.getSession(sessionId)!
  }
  endSession(sessionId: string): boolean {
    return this.run("UPDATE sessions SET state = 'ended', ended_at = ? WHERE session_id = ? AND state = 'live'", this.now(), sessionId).changes === 1
  }
  getSession(sessionId: string): Session | undefined {
    return this.one<Session>('SELECT * FROM sessions WHERE session_id = ?', sessionId)
  }
  /** The most recent session of a talk, live or ended. */
  /** Section 3 (P7/P8): a talk's sessions, newest first, with what the review screen needs to list them. */
  listSessions(talkId: string): Array<Session & { notes: number; review: boolean }> {
    return this.all<Session & { notes: number; review: number }>(
      `SELECT s.*, (SELECT count(*) FROM notes n WHERE n.session_id = s.session_id) AS notes,
              EXISTS (SELECT 1 FROM reviews r WHERE r.session_id = s.session_id) AS review
       FROM sessions s WHERE s.talk_id = ? ORDER BY s.started_at DESC`,
      talkId,
    ).map(s => ({ ...s, review: s.review === 1 }))
  }
  lastSession(talkId: string): Session | undefined {
    return this.one<Session>('SELECT * FROM sessions WHERE talk_id = ? ORDER BY started_at DESC, rowid DESC LIMIT 1', talkId)
  }
  liveSession(talkId: string): Session | undefined {
    return this.one<Session>("SELECT * FROM sessions WHERE talk_id = ? AND state = 'live' ORDER BY started_at DESC LIMIT 1", talkId)
  }

  /** A session that still runs: live, and not abandoned (started more than ABANDONED_AFTER_MS ago). */
  isRunning(s: Pick<Session, 'state' | 'started_at'>): boolean {
    return s.state === 'live' && this.now() - s.started_at <= ABANDONED_AFTER_MS
  }

  /**
   * Privacy (T9, section 3's delete): remove an ended session's notes, revisions
   * and delivery log. A live session can't be deleted, unless it was abandoned
   * (never ended, started more than ABANDONED_AFTER_MS ago): that one is ended first, then deleted.
   */
  deleteSession(sessionId: string): 'deleted' | 'live' | 'unknown' {
    return this.tx(() => {
      const s = this.getSession(sessionId)
      if (!s) return 'unknown'
      if (s.state === 'live') {
        if (this.isRunning(s)) return 'live'
        this.run("UPDATE sessions SET state = 'ended', ended_at = ? WHERE session_id = ?", this.now(), sessionId)
      }
      const ids = `SELECT note_id FROM notes WHERE session_id = ?`
      this.run(`DELETE FROM delivery_events WHERE note_id IN (${ids})`, sessionId)
      this.run(`DELETE FROM note_revisions WHERE note_id IN (${ids})`, sessionId)
      this.run('DELETE FROM notes WHERE session_id = ?', sessionId)
      this.run('DELETE FROM reviews WHERE session_id = ?', sessionId)
      this.run('DELETE FROM sessions WHERE session_id = ?', sessionId)
      return 'deleted'
    })
  }

  /** Delete a talk and everything kept for it (material, decisions, sessions, notes, reviews, Telegram links).
   *  Refused while one of its sessions is live; an abandoned live session doesn't count. */
  deleteTalk(talkId: string): 'deleted' | 'live' | 'unknown' {
    return this.tx(() => {
      if (!this.getTalk(talkId)) return 'unknown'
      if (this.one('SELECT 1 AS x FROM sessions WHERE talk_id = ? AND state = ? AND started_at >= ?', talkId, 'live', this.now() - ABANDONED_AFTER_MS)) return 'live'
      const sessions = 'SELECT session_id FROM sessions WHERE talk_id = ?'
      const notes = `SELECT note_id FROM notes WHERE session_id IN (${sessions})`
      this.run(`DELETE FROM delivery_events WHERE note_id IN (${notes})`, talkId)
      this.run(`DELETE FROM note_revisions WHERE note_id IN (${notes})`, talkId)
      this.run(`DELETE FROM notes WHERE session_id IN (${sessions})`, talkId)
      this.run(`DELETE FROM reviews WHERE session_id IN (${sessions})`, talkId)
      this.run('DELETE FROM sessions WHERE talk_id = ?', talkId)
      this.run('DELETE FROM pairings WHERE talk_id = ?', talkId)
      this.run('DELETE FROM invites WHERE talk_id = ?', talkId)
      this.run('DELETE FROM source_units WHERE source_id IN (SELECT source_id FROM sources WHERE talk_id = ?)', talkId)
      this.run('DELETE FROM source_pages WHERE source_id IN (SELECT source_id FROM sources WHERE talk_id = ?)', talkId)
      this.run('DELETE FROM source_files WHERE source_id IN (SELECT source_id FROM sources WHERE talk_id = ?)', talkId)
      for (const t of ['sources', 'corrections', 'prep_inbox', 'app_tokens', 'speaker_invites', 'speaker_links', 'conflict_cards', 'presenters', 'talks']) this.run(`DELETE FROM ${t} WHERE talk_id = ?`, talkId)
      return 'deleted'
    })
  }

  // ── glasses-app tokens (T9) ─────────────────────────────────────────────────
  issueAppToken(token: string, talkId: string, ttlMs: number) {
    const at = this.now()
    this.run('INSERT INTO app_tokens (token_hash, talk_id, created_at, expires_at) VALUES (?, ?, ?, ?)', sha256(token), talkId, at, at + ttlMs)
    return at + ttlMs
  }
  appTokenValid(token: string, talkId: string): boolean {
    const row = this.one<{ talk_id: string; expires_at: number; revoked_at: number | null }>('SELECT talk_id, expires_at, revoked_at FROM app_tokens WHERE token_hash = ?', sha256(token))
    return !!row && row.talk_id === talkId && row.revoked_at === null && row.expires_at > this.now()
  }
  revokeAppTokens(talkId: string) {
    this.run('UPDATE app_tokens SET revoked_at = ? WHERE talk_id = ? AND revoked_at IS NULL', this.now(), talkId)
  }

  // ── notes ──────────────────────────────────────────────────────────────────
  /** One Telegram message → one note. A second call for the same message returns the existing note. */
  addNote(n: {
    session_id: string
    chat_id: number
    message_id: number
    sender_user_id: number
    sender_name: string
    recipient_presenter_id: string
    text: string
  }): { note: Note; created: boolean } {
    return this.tx(() => {
      const noteId = noteIdFor(n.chat_id, n.message_id)
      const existing = this.getNote(noteId)
      if (existing) return { note: existing, created: false }
      const at = this.now()
      this.run(
        `INSERT INTO notes (note_id, session_id, chat_id, message_id, sender_user_id, sender_name, recipient_presenter_id, revision, text, state, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, 'received', ?, ?)`,
        noteId,
        n.session_id,
        n.chat_id,
        n.message_id,
        n.sender_user_id,
        n.sender_name,
        n.recipient_presenter_id,
        n.text,
        at,
        at,
      )
      this.run('INSERT INTO note_revisions (note_id, revision, text, at) VALUES (?, 1, ?, ?)', noteId, n.text, at)
      this.logEvent(noteId, 1, 'received', 'telegram', at)
      return { note: this.getNote(noteId)!, created: true }
    })
  }

  /**
   * A correction (T7): the newest text wins and starts again at `received`.
   * Returns null when nothing changes: same text, unknown note, or a final state.
   */
  reviseNote(noteId: string, text: string): Note | null {
    return this.tx(() => {
      const note = this.getNote(noteId)
      if (!note || note.text === text || !canRevise(note.state)) return null
      const at = this.now()
      const revision = note.revision + 1
      this.run("UPDATE notes SET revision = ?, text = ?, state = 'received', updated_at = ? WHERE note_id = ?", revision, text, at, noteId)
      this.run('INSERT INTO note_revisions (note_id, revision, text, at) VALUES (?, ?, ?, ?)', noteId, revision, text, at)
      this.logEvent(noteId, revision, 'received', 'telegram', at)
      return this.getNote(noteId)!
    })
  }

  /**
   * Move a note to `to`. A repeat of the current state, a report for an older
   * revision, or a move the state machine doesn't allow is a no-op (null).
   */
  setNoteState(noteId: string, to: NoteState, source: StateSource, revision?: number): Note | null {
    return this.tx(() => {
      const note = this.getNote(noteId)
      if (!note || note.state === to || !canMove(note.state, to)) return null
      if (revision !== undefined && revision !== note.revision) return null
      const at = this.now()
      this.run('UPDATE notes SET state = ?, updated_at = ? WHERE note_id = ?', to, at, noteId)
      this.logEvent(noteId, note.revision, to, source, at)
      return this.getNote(noteId)!
    })
  }

  setStatusMessage(noteId: string, messageId: number) {
    this.run('UPDATE notes SET status_message_id = ? WHERE note_id = ?', messageId, noteId)
  }

  /** Notes this sender created since `sinceMs` (per-sender rate limit, T3). */
  recentNotesBy(senderUserId: number, sinceMs: number): number {
    return this.one<{ n: number }>('SELECT count(*) AS n FROM notes WHERE sender_user_id = ? AND created_at >= ?', senderUserId, sinceMs)?.n ?? 0
  }

  /** The note whose status card is this bot message (a /withdraw sent as a reply to the card). */
  noteByStatusMessage(chatId: number, messageId: number): Note | undefined {
    return this.one<Note>('SELECT * FROM notes WHERE chat_id = ? AND status_message_id = ?', chatId, messageId)
  }

  /** The sender's most recent note that can still be withdrawn, in a live session. */
  latestOpenNote(senderUserId: number): Note | undefined {
    return this.one<Note>(
      `SELECT n.* FROM notes n JOIN sessions s ON s.session_id = n.session_id
       WHERE n.sender_user_id = ? AND s.state = 'live' AND n.state NOT IN ('spoken', 'withdrawn', 'expired', 'rejected')
       ORDER BY n.created_at DESC, n.message_id DESC LIMIT 1`,
      senderUserId,
    )
  }

  /** Notes in live sessions still waiting to be shown whose newest text is older than `cutoffMs` (T8). */
  expirable(cutoffMs: number): Note[] {
    return this.all<Note>(
      `SELECT n.* FROM notes n JOIN sessions s ON s.session_id = n.session_id
       WHERE s.state = 'live' AND n.state IN ('received', 'pending', 'delivered')
         AND (SELECT max(at) FROM note_revisions r WHERE r.note_id = n.note_id) < ?`,
      cutoffMs,
    )
  }

  /** Notes with a status card in live sessions (cards to catch up after a restart). */
  liveNotesWithCards(): Note[] {
    return this.all<Note>("SELECT n.* FROM notes n JOIN sessions s ON s.session_id = n.session_id WHERE s.state = 'live' AND n.status_message_id IS NOT NULL")
  }

  getNote(noteId: string): Note | undefined {
    const row = this.one<Note>('SELECT * FROM notes WHERE note_id = ?', noteId)
    if (row && !isNoteState(row.state)) throw new Error(`note ${noteId} has unknown state ${row.state}`)
    return row
  }
  /** A sender's notes in a session (their own /status, T9: nothing of anyone else's). */
  notesBy(sessionId: string, senderUserId: number): Note[] {
    return this.all<Note>('SELECT * FROM notes WHERE session_id = ? AND sender_user_id = ? ORDER BY created_at, message_id', sessionId, senderUserId)
  }

  listNotes(sessionId: string): Note[] {
    return this.all<Note>('SELECT * FROM notes WHERE session_id = ? ORDER BY created_at, note_id', sessionId)
  }
  revisions(noteId: string): Revision[] {
    return this.all<Revision>('SELECT * FROM note_revisions WHERE note_id = ? ORDER BY revision', noteId)
  }
  events(noteId: string): DeliveryEvent[] {
    return this.all<DeliveryEvent>('SELECT * FROM delivery_events WHERE note_id = ? ORDER BY id', noteId)
  }

  // ── section 3: material (P1) ────────────────────────────────────────────────
  /**
   * A new source, or a new revision of an existing one (same source_id). Every
   * revision's units are kept, so a result that cites an old revision can still
   * be traced, but only the current one is live.
   */
  putSource(s: { source_id: string; talk_id: string; name: string; format: SourceFormat; units: SourceUnit[] }): Source {
    return this.tx(() => {
      const at = this.now()
      const old = this.getSource(s.source_id)
      if (old && old.talk_id !== s.talk_id) throw new Error(`${s.source_id} belongs to another talk`)
      const revision = (old?.revision ?? 0) + 1
      if (old) this.run('UPDATE sources SET name = ?, format = ?, revision = ?, active = 1, updated_at = ? WHERE source_id = ?', s.name, s.format, revision, at, s.source_id)
      else this.run('INSERT INTO sources (source_id, talk_id, name, format, revision, active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)', s.source_id, s.talk_id, s.name, s.format, revision, at, at)
      s.units.forEach((u, idx) =>
        this.run('INSERT INTO source_units (source_id, revision, idx, ref, kind, text, readable) VALUES (?, ?, ?, ?, ?, ?, ?)', s.source_id, revision, idx, u.ref, u.kind, u.text, u.readable ? 1 : 0),
      )
      return this.getSource(s.source_id)!
    })
  }
  renameSource(sourceId: string, name: string) {
    this.run('UPDATE sources SET name = ?, updated_at = ? WHERE source_id = ?', name, this.now(), sourceId)
  }
  /** Stop using a source. Its units stay for tracing, but nothing live may cite it. */
  removeSource(sourceId: string): boolean {
    return this.run('UPDATE sources SET active = 0, updated_at = ? WHERE source_id = ? AND active = 1', this.now(), sourceId).changes === 1
  }
  getSource(sourceId: string): Source | undefined {
    const r = this.one<SourceRow>('SELECT * FROM sources WHERE source_id = ?', sourceId)
    return r && sourceOf(r)
  }
  listSources(talkId: string, opts: { all?: boolean } = {}): Source[] {
    return this.all<SourceRow>(`SELECT * FROM sources WHERE talk_id = ? ${opts.all ? '' : 'AND active = 1'} ORDER BY created_at, source_id`, talkId).map(sourceOf)
  }
  units(sourceId: string, revision: number): SourceUnit[] {
    return this.all<Omit<SourceUnit, 'readable'> & { readable: number }>('SELECT ref, kind, text, readable FROM source_units WHERE source_id = ? AND revision = ? ORDER BY idx', sourceId, revision).map(u => ({
      ...u,
      readable: u.readable === 1,
    }))
  }
  /** A page's picture for one revision (a data: URL). Older revisions' pictures are dropped. */
  putPage(sourceId: string, revision: number, idx: number, image: string) {
    this.tx(() => {
      this.run('DELETE FROM source_pages WHERE source_id = ? AND revision <> ?', sourceId, revision)
      this.run('INSERT OR REPLACE INTO source_pages (source_id, revision, idx, image) VALUES (?, ?, ?, ?)', sourceId, revision, idx, image)
    })
  }
  pageImage(sourceId: string, revision: number, idx: number): string | undefined {
    return this.one<{ image: string }>('SELECT image FROM source_pages WHERE source_id = ? AND revision = ? AND idx = ?', sourceId, revision, idx)?.image
  }
  /** The uploaded file (base64) for one revision; older revisions' files are dropped. */
  putFile(sourceId: string, revision: number, mime: string, data: string) {
    this.tx(() => {
      this.run('DELETE FROM source_files WHERE source_id = ?', sourceId)
      this.run('INSERT INTO source_files (source_id, revision, mime, data) VALUES (?, ?, ?, ?)', sourceId, revision, mime, data)
    })
  }
  file(sourceId: string, revision: number): { mime: string; data: string } | undefined {
    return this.one<{ mime: string; data: string }>('SELECT mime, data FROM source_files WHERE source_id = ? AND revision = ?', sourceId, revision)
  }
  hasFile(sourceId: string, revision: number): boolean {
    return !!this.one('SELECT 1 AS x FROM source_files WHERE source_id = ? AND revision = ?', sourceId, revision)
  }
  /** Which pages of this revision have a picture. */
  pagesWithImages(sourceId: string, revision: number): number[] {
    return this.all<{ idx: number }>('SELECT idx FROM source_pages WHERE source_id = ? AND revision = ? ORDER BY idx', sourceId, revision).map(r => r.idx)
  }

  /** What every live result must be based on: each active source at its current revision. */
  basis(talkId: string): Array<{ source_id: string; revision: number }> {
    return this.listSources(talkId).map(s => ({ source_id: s.source_id, revision: s.revision }))
  }

  // ── section 3: corrections (P1; the phone and section 4's bot share them) ──
  corrections(talkId: string): Correction[] {
    return this.all<Correction>('SELECT * FROM corrections WHERE talk_id = ? ORDER BY at, version', talkId)
  }
  /** The newest decision per target. */
  latestCorrection(talkId: string, target: string): Correction | undefined {
    return this.one<Correction>('SELECT * FROM corrections WHERE talk_id = ? AND target = ? ORDER BY version DESC LIMIT 1', talkId, target)
  }
  /**
   * Record a decision made against `seenVersion` (how many decisions the person
   * had seen for this target). Someone else decided meanwhile → 'stale' with the
   * latest, and nothing changes (PRD p.8: a stale selection prompts a refresh).
   */
  addCorrection(
    c: Omit<Correction, 'version' | 'at' | 'sent_at' | 'target'> & { seenVersion: number },
  ): { ok: true; correction: Correction } | { ok: false; latest: Correction | undefined } {
    return this.tx(() => {
      const target = c.conflict_id ? `conflict:${c.conflict_id}` : `point:${c.point_id}`
      const latest = this.latestCorrection(c.talk_id, target)
      if ((latest?.version ?? 0) !== c.seenVersion) return { ok: false as const, latest }
      const version = (latest?.version ?? 0) + 1
      this.run(
        `INSERT INTO corrections (correction_id, talk_id, target, conflict_id, point_id, resolution, option_index, value, author_presenter_id, via, version, at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        c.correction_id,
        c.talk_id,
        target,
        c.conflict_id,
        c.point_id,
        c.resolution,
        c.option_index,
        c.value,
        c.author_presenter_id,
        c.via,
        version,
        this.now(),
      )
      return { ok: true as const, correction: this.one<Correction>('SELECT * FROM corrections WHERE correction_id = ?', c.correction_id)! }
    })
  }
  markCorrectionSent(correctionId: string) {
    this.run('UPDATE corrections SET sent_at = ? WHERE correction_id = ? AND sent_at IS NULL', this.now(), correctionId)
  }

  // ── section 4: the speaker's Telegram (Q0, Q1) ───────────────────────────────
  insertSpeakerInvite(i: Omit<SpeakerInvite, 'used_at' | 'used_by' | 'revoked_at'>) {
    this.run('INSERT INTO speaker_invites (token, talk_id, presenter_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?)', i.token, i.talk_id, i.presenter_id, i.created_at, i.expires_at)
  }
  getSpeakerInvite(token: string): SpeakerInvite | undefined {
    return this.one<SpeakerInvite>('SELECT * FROM speaker_invites WHERE token = ?', token)
  }
  /** Earlier unused speaker links for this talk stop working when a new one is made. */
  revokeSpeakerInvites(talkId: string) {
    this.run('UPDATE speaker_invites SET revoked_at = ? WHERE talk_id = ? AND used_at IS NULL AND revoked_at IS NULL', this.now(), talkId)
  }
  /** Use the invite and link this account as the talk's speaker (replacing any other). */
  linkSpeaker(token: string, who: { telegram_user_id: number; chat_id: number; name: string }): SpeakerLink | undefined {
    return this.tx(() => {
      const inv = this.getSpeakerInvite(token)
      if (!inv || inv.used_at !== null || inv.revoked_at !== null || this.now() >= inv.expires_at) return undefined
      this.run('UPDATE speaker_invites SET used_at = ?, used_by = ? WHERE token = ?', this.now(), who.telegram_user_id, token)
      this.run("UPDATE speaker_links SET revoked_at = ?, revoked_reason = 'replaced' WHERE talk_id = ? AND revoked_at IS NULL", this.now(), inv.talk_id)
      this.run(
        'INSERT INTO speaker_links (talk_id, presenter_id, telegram_user_id, chat_id, name, linked_at) VALUES (?, ?, ?, ?, ?, ?)',
        inv.talk_id,
        inv.presenter_id,
        who.telegram_user_id,
        who.chat_id,
        who.name,
        this.now(),
      )
      return this.speakerLink(inv.talk_id)
    })
  }
  speakerLink(talkId: string): SpeakerLink | undefined {
    return this.one<SpeakerLink>('SELECT * FROM speaker_links WHERE talk_id = ? AND revoked_at IS NULL', talkId)
  }
  speakerLinksOf(telegramUserId: number): SpeakerLink[] {
    return this.all<SpeakerLink>('SELECT * FROM speaker_links WHERE telegram_user_id = ? AND revoked_at IS NULL ORDER BY linked_at', telegramUserId)
  }
  unlinkSpeaker(talkId: string, reason: 'phone' | 'stop' | 'blocked'): SpeakerLink | undefined {
    const link = this.speakerLink(talkId)
    if (!link) return undefined
    this.run('UPDATE speaker_links SET revoked_at = ?, revoked_reason = ? WHERE id = ?', this.now(), reason, link.id)
    return link
  }
  /** Claims the card slot for a conflict in a chat (so two syncs never send two cards). */
  claimConflictCard(talkId: string, conflictId: string, chatId: number): ConflictCard | undefined {
    return this.tx(() => {
      if (this.conflictCard(talkId, conflictId, chatId)) return undefined
      const r = this.run('INSERT INTO conflict_cards (talk_id, conflict_id, chat_id, created_at) VALUES (?, ?, ?, ?)', talkId, conflictId, chatId, this.now())
      return this.getConflictCard(Number(r.lastInsertRowid))
    })
  }
  /** The open card for a conflict in a chat (the newest, if /conflicts re-sent it). */
  conflictCard(talkId: string, conflictId: string, chatId: number): ConflictCard | undefined {
    return this.one<ConflictCard>('SELECT * FROM conflict_cards WHERE talk_id = ? AND conflict_id = ? AND chat_id = ? AND closed_at IS NULL ORDER BY handle DESC LIMIT 1', talkId, conflictId, chatId)
  }
  getConflictCard(handle: number): ConflictCard | undefined {
    return this.one<ConflictCard>('SELECT * FROM conflict_cards WHERE handle = ?', handle)
  }
  openConflictCards(talkId: string): ConflictCard[] {
    return this.all<ConflictCard>('SELECT * FROM conflict_cards WHERE talk_id = ? AND closed_at IS NULL ORDER BY handle', talkId)
  }
  setConflictCardMessage(handle: number, messageId: number) {
    this.run('UPDATE conflict_cards SET message_id = ? WHERE handle = ?', messageId, handle)
  }
  closeConflictCard(handle: number) {
    this.run('UPDATE conflict_cards SET closed_at = ? WHERE handle = ? AND closed_at IS NULL', this.now(), handle)
  }

  // ── section 3: what Adhvik's service returned (P1) ──────────────────────────
  putInbox(talkId: string, type: 'prep_result' | 'conflicts', body: Record<string, unknown>, simulated: boolean) {
    this.run(
      'INSERT INTO prep_inbox (talk_id, type, body, simulated, at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(talk_id, type) DO UPDATE SET body = excluded.body, simulated = excluded.simulated, at = excluded.at',
      talkId,
      type,
      JSON.stringify(body),
      simulated ? 1 : 0,
      this.now(),
    )
  }
  getInbox(talkId: string, type: 'prep_result' | 'conflicts'): Inbox | undefined {
    const r = this.one<{ body: string; simulated: number; at: number }>('SELECT body, simulated, at FROM prep_inbox WHERE talk_id = ? AND type = ?', talkId, type)
    return r && { body: JSON.parse(r.body) as Record<string, unknown>, simulated: r.simulated === 1, at: r.at }
  }
  putReview(sessionId: string, body: Record<string, unknown>, simulated: boolean) {
    this.run(
      'INSERT INTO reviews (session_id, body, simulated, at) VALUES (?, ?, ?, ?) ON CONFLICT(session_id) DO UPDATE SET body = excluded.body, simulated = excluded.simulated, at = excluded.at',
      sessionId,
      JSON.stringify(body),
      simulated ? 1 : 0,
      this.now(),
    )
  }
  getReview(sessionId: string): Inbox | undefined {
    const r = this.one<{ body: string; simulated: number; at: number }>('SELECT body, simulated, at FROM reviews WHERE session_id = ?', sessionId)
    return r && { body: JSON.parse(r.body) as Record<string, unknown>, simulated: r.simulated === 1, at: r.at }
  }

  private logEvent(noteId: string, revision: number, state: NoteState, source: StateSource, at: number) {
    this.run('INSERT INTO delivery_events (note_id, revision, state, at, source) VALUES (?, ?, ?, ?, ?)', noteId, revision, state, at, source)
  }
}
