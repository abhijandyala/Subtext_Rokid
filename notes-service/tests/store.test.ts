import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ABANDONED_AFTER_MS, noteIdFor, Store } from '../src/store.ts'

const dirs: string[] = []
const tempDb = () => {
  const dir = mkdtempSync(join(tmpdir(), 'notes-store-'))
  dirs.push(dir)
  return join(dir, 'notes.db')
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

/** A talk with Abhi wearing the glasses, Adhvik paired from Telegram, and a live session. */
function seeded(path = ':memory:') {
  const store = new Store(path)
  store.upsertTalk('talk-1', 'Pitch · Speaking cues')
  store.upsertPresenter({ presenter_id: 'abhi', talk_id: 'talk-1', name: 'Abhi', wears_glasses: true })
  store.upsertPresenter({ presenter_id: 'adhvik', talk_id: 'talk-1', name: 'Adhvik', wears_glasses: false })
  store.pair({ telegram_user_id: 501, chat_id: 501, talk_id: 'talk-1', display_name: 'Adhvik', recipient_presenter_id: 'abhi', invite_token: null })
  store.startSession('s-1', 'talk-1')
  return store
}
const note = (message_id: number, text = 'Mention the pilot') => ({
  session_id: 's-1',
  chat_id: 501,
  message_id,
  sender_user_id: 501,
  sender_name: 'Adhvik',
  recipient_presenter_id: 'abhi',
  text,
})

describe('Store: idempotent writes', () => {
  it('claims an update once', () => {
    const store = seeded()
    expect(store.claimUpdate(1001)).toBe(true)
    expect(store.claimUpdate(1001)).toBe(false)
    expect(store.counts().processed_updates).toBe(1)
  })

  it('makes one note per Telegram message, however often it is added', () => {
    const store = seeded()
    const first = store.addNote(note(7))
    const before = store.counts()
    const again = store.addNote(note(7))
    expect(first.created).toBe(true)
    expect(again.created).toBe(false)
    expect(again.note.note_id).toBe(noteIdFor(501, 7))
    expect(store.counts()).toEqual(before)
    expect(first.note).toMatchObject({ revision: 1, state: 'received', sender_name: 'Adhvik', recipient_presenter_id: 'abhi' })
  })

  it('logs a state change once and ignores repeats and illegal moves', () => {
    const store = seeded()
    const { note: n } = store.addNote(note(7))
    expect(store.setNoteState(n.note_id, 'delivered', 'app')).not.toBeNull()
    const before = store.counts()
    expect(store.setNoteState(n.note_id, 'delivered', 'app')).toBeNull() // repeat
    expect(store.setNoteState(n.note_id, 'rejected', 'service')).toBeNull() // not from delivered
    expect(store.counts()).toEqual(before)
    expect(store.events(n.note_id).map(e => e.state)).toEqual(['received', 'delivered'])
  })

  it('keeps the newest revision and the old text, and ignores a same-text edit', () => {
    const store = seeded()
    const { note: n } = store.addNote(note(7, 'Mention the pilt'))
    store.setNoteState(n.note_id, 'delivered', 'app')
    const r2 = store.reviseNote(n.note_id, 'Mention the pilot')
    expect(r2).toMatchObject({ revision: 2, text: 'Mention the pilot', state: 'received' })
    const before = store.counts()
    expect(store.reviseNote(n.note_id, 'Mention the pilot')).toBeNull()
    expect(store.counts()).toEqual(before)
    expect(store.revisions(n.note_id).map(r => r.text)).toEqual(['Mention the pilt', 'Mention the pilot'])
  })

  it('ignores a report about an older revision', () => {
    const store = seeded()
    const { note: n } = store.addNote(note(7, 'one'))
    store.reviseNote(n.note_id, 'two')
    expect(store.setNoteState(n.note_id, 'delivered', 'app', 1)).toBeNull()
    expect(store.setNoteState(n.note_id, 'delivered', 'app', 2)).not.toBeNull()
  })

  it('refuses to revise or move a withdrawn note', () => {
    const store = seeded()
    const { note: n } = store.addNote(note(7))
    store.setNoteState(n.note_id, 'withdrawn', 'telegram')
    expect(store.reviseNote(n.note_id, 'new text')).toBeNull()
    expect(store.setNoteState(n.note_id, 'shown', 'app')).toBeNull()
  })

  it('uses an invite once and only before it is revoked', () => {
    const store = seeded()
    const base = { talk_id: 'talk-1', recipient_presenter_id: 'abhi', sender_presenter_id: null, display_name: null, created_at: 0, expires_at: 1 }
    store.insertInvite({ token: 'tok-a', ...base })
    store.insertInvite({ token: 'tok-b', ...base })
    expect(store.useInvite('tok-a', 501)).toBe(true)
    expect(store.useInvite('tok-a', 502)).toBe(false)
    store.revokeInvite('tok-b')
    expect(store.useInvite('tok-b', 501)).toBe(false)
    expect(store.getInvite('tok-a')).toMatchObject({ used_by: 501 })
  })

  it('moves a re-paired user to the new talk and can end a pairing once', () => {
    const store = seeded()
    store.upsertTalk('talk-2', 'Demo day')
    store.upsertPresenter({ presenter_id: 'sam', talk_id: 'talk-2', name: 'Sam', wears_glasses: true })
    store.pair({ telegram_user_id: 501, chat_id: 501, talk_id: 'talk-2', display_name: 'Adhvik', recipient_presenter_id: 'sam', invite_token: null })
    expect(store.activePairing(501)).toMatchObject({ talk_id: 'talk-2', recipient_presenter_id: 'sam' })
    expect(store.counts().pairings).toBe(1)
    expect(store.revokePairing(501, 'blocked')).toBe(true)
    expect(store.revokePairing(501, 'blocked')).toBe(false)
    expect(store.activePairing(501)).toBeUndefined()
  })

  it('mirrors one live session per talk and ends it once', () => {
    const store = seeded()
    expect(store.liveSession('talk-1')?.session_id).toBe('s-1')
    store.startSession('s-1', 'talk-1') // replayed start
    expect(store.counts().sessions).toBe(1)
    expect(store.endSession('s-1')).toBe(true)
    expect(store.endSession('s-1')).toBe(false)
    expect(store.liveSession('talk-1')).toBeUndefined()
  })

  it('rolls back a failed transaction', () => {
    const store = seeded()
    const before = store.counts()
    expect(() =>
      store.tx(() => {
        store.addNote(note(9))
        throw new Error('boom')
      }),
    ).toThrow('boom')
    expect(store.counts()).toEqual(before)
  })
})

describe('Store: survives restarts', () => {
  it('keeps notes, revisions, states and the log across close and reopen', () => {
    const path = tempDb()
    const a = seeded(path)
    const { note: n } = a.addNote(note(7, 'first'))
    a.reviseNote(n.note_id, 'second')
    a.setNoteState(n.note_id, 'delivered', 'app')
    a.setNoteState(n.note_id, 'shown', 'app')
    a.setKv('poll_offset', '1042')
    a.close()

    const b = new Store(path)
    expect(b.getNote(n.note_id)).toMatchObject({ revision: 2, text: 'second', state: 'shown' })
    expect(b.events(n.note_id).map(e => `${e.revision}:${e.state}`)).toEqual(['1:received', '2:received', '2:delivered', '2:shown'])
    expect(b.getKv('poll_offset')).toBe('1042')
    expect(b.liveSession('talk-1')?.session_id).toBe('s-1')
    b.close()
  })

  it('keeps everything after the process is killed mid-session (SIGKILL, no close)', () => {
    const path = tempDb()
    seeded(path).close()
    const script = `
      import { Store } from ${JSON.stringify(new URL('../src/store.ts', import.meta.url).pathname)}
      const s = new Store(${JSON.stringify(path)})
      for (let i = 1; i <= 20; i++) {
        const { note } = s.addNote({ session_id: 's-1', chat_id: 501, message_id: i, sender_user_id: 501, sender_name: 'Adhvik', recipient_presenter_id: 'abhi', text: 'note ' + i })
        s.setNoteState(note.note_id, 'delivered', 'app')
        if (i % 2) s.setNoteState(note.note_id, 'shown', 'app')
      }
      process.kill(process.pid, 'SIGKILL')
    `
    const child = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--import', 'tsx', '--input-type=module', '-e', script], { encoding: 'utf8' })
    expect(child.signal).toBe('SIGKILL')

    const after = new Store(path)
    const notes = after.listNotes('s-1')
    expect(notes).toHaveLength(20)
    expect(notes.filter(n => n.state === 'shown')).toHaveLength(10)
    expect(notes.filter(n => n.state === 'delivered')).toHaveLength(10)
    expect(after.counts().delivery_events).toBe(20 + 20 + 10)
    after.close()
  })
})

describe('Store: abandoned pitches (never ended, started more than 6 h ago)', () => {
  const at = (now: { t: number }) => {
    const store = new Store(':memory:', () => now.t)
    store.upsertTalk('talk-1', 'Pitch')
    store.startSession('s-1', 'talk-1')
    return store
  }
  it('deletes a live session once it is past ABANDONED_AFTER_MS, but not before', () => {
    const now = { t: 1_000_000 }
    const store = at(now)
    now.t += ABANDONED_AFTER_MS - 60_000
    expect(store.deleteSession('s-1')).toBe('live')
    expect(store.isRunning(store.getSession('s-1')!)).toBe(true)
    now.t += 2 * 60_000
    expect(store.isRunning(store.getSession('s-1')!)).toBe(false)
    expect(store.deleteSession('s-1')).toBe('deleted')
    expect(store.getSession('s-1')).toBeUndefined()
  })
  it('deletes a talk whose only live session was abandoned, but not one still running', () => {
    const now = { t: 1_000_000 }
    const store = at(now)
    expect(store.deleteTalk('talk-1')).toBe('live')
    now.t += ABANDONED_AFTER_MS + 1
    expect(store.deleteTalk('talk-1')).toBe('deleted')
    expect(store.getTalk('talk-1')).toBeUndefined()
    expect(ABANDONED_AFTER_MS).toBe(6 * 3_600_000)
  })
})
