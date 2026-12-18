// T6 status card, T7 correct/withdraw, T8 lifecycle/expiry/outages, all
// against the fake Telegram and a fake glasses app on the relay.
import { describe, expect, it } from 'vitest'
import { cardText } from '../src/cards.ts'
import { copy } from '../src/copy.ts'
import { createInvite, joinWithInvite } from '../src/pairing.ts'
import { Store } from '../src/store.ts'
import { fakeApp, running, sleep, until, type Running } from './helpers.ts'

const ADHVIK = { id: 501, first_name: 'Adhvik' }
const SAM = { id: 502, first_name: 'Sam' }
const TALK = { talk_id: 'talk-1', session_id: 's-1' }

async function ready(extra: Parameters<typeof running>[0] = {}) {
  const r = await running(extra)
  const s = r.svc.store
  s.upsertTalk('talk-1', 'Pitch · Speaking cues')
  s.upsertPresenter({ presenter_id: 'abhi', talk_id: 'talk-1', name: 'Abhi', wears_glasses: true })
  for (const u of [ADHVIK, SAM]) joinWithInvite(s, createInvite(s, { talk_id: 'talk-1', recipient_presenter_id: 'abhi' }).token, { id: u.id, chat_id: u.id, first_name: u.first_name })
  return r
}
async function withApp(r: Running, opts: { autoAck?: boolean } = {}) {
  const app = await fakeApp(r.svc.port, { ...TALK, ...opts })
  await until('relay ready', () => app.got.some(m => m.type === 'relay_ready'))
  return app
}
/** Send a note; returns its id, the teammate's message id and its card's message id. */
async function note(r: Running, text: string, who = ADHVIK) {
  const u = r.tg.text(who, text)
  await r.settle()
  const id = `tg-${who.id}-${u.message.message_id}`
  await until('card', () => r.svc.store.getNote(id)?.status_message_id != null)
  return { id, msg: u.message.message_id, card: r.svc.store.getNote(id)!.status_message_id! }
}
const card = (r: Running, n: { card: number }, who = ADHVIK) => r.tg.textOf(who.id, n.card) ?? ''
const waitCard = (r: Running, n: { card: number }, starts: string, who = ADHVIK) => until(`card "${starts}"`, () => card(r, n, who).startsWith(starts), 4000)
const state = (r: Running, id: string) => r.svc.store.getNote(id)?.state
const cardsSent = (r: Running) => r.tg.sent.filter(m => (m.payload.reply_markup as { inline_keyboard?: unknown[] } | undefined)?.inline_keyboard?.length).length

describe('T6 status card', () => {
  it('moves received → delivered → shown → hidden → spoken in place, with Withdraw until it is final', async () => {
    const r = await ready()
    const app = await withApp(r, { autoAck: false })
    const n = await note(r, 'Mention the pilot')
    expect(card(r, n)).toMatch(/^Got it\. Waiting for a pause in Abhi’s talk\.\n\nEdit your message to correct it\.$/)
    expect(r.tg.buttons(ADHVIK.id, n.card)).toEqual([`wd:${n.id}`])
    app.report(n.id, 1, 'delivered')
    await waitCard(r, n, 'On Abhi’s glasses, waiting for a pause.')
    app.report(n.id, 1, 'shown')
    await waitCard(r, n, 'Shown to Abhi.')
    await until('👀 reaction', () => r.tg.reactions.get(`${ADHVIK.id}:${n.msg}`) === '👀') // set right after the card edit
    app.report(n.id, 1, 'hidden')
    await waitCard(r, n, 'Shown to Abhi, then hidden from the lens. (Hiding doesn’t mean it was used or ignored.)')
    app.report(n.id, 1, 'spoken')
    await waitCard(r, n, 'Abhi said it.')
    expect(card(r, n)).toBe('Abhi said it.') // final: no correction hint
    expect(r.tg.buttons(ADHVIK.id, n.card)).toEqual([]) // and no Withdraw
    await until('🫡 reaction', () => r.tg.reactions.get(`${ADHVIK.id}:${n.msg}`) === '🫡') // set right after the card edit
    expect(r.tg.sent).toHaveLength(1) // one card, only ever edited
  })

  it('coalesces a burst of changes into at most one edit per second, ending on the latest state', async () => {
    const r = await ready({ cardEveryMs: 1000 })
    const app = await withApp(r, { autoAck: false })
    const n = await note(r, 'Mention the pilot')
    await sleep(1100) // past the first window
    const before = r.svc.cards.edits
    app.report(n.id, 1, 'delivered')
    app.report(n.id, 1, 'shown')
    app.report(n.id, 1, 'hidden')
    await waitCard(r, n, 'Shown to Abhi, then hidden')
    await sleep(1200)
    expect(r.svc.cards.edits - before).toBeLessThanOrEqual(2)
    expect(card(r, n)).toMatch(/^Shown to Abhi, then hidden/)
  })

  it('says pending when the glasses are unreachable', async () => {
    const r = await ready()
    r.svc.store.startSession('s-1', 'talk-1')
    const n = await note(r, 'Mention the pilot')
    expect(card(r, n)).toMatch(/^Can’t reach Abhi’s glasses right now/)
    await withApp(r)
    await waitCard(r, n, 'On Abhi’s glasses, waiting for a pause.')
  })

  it('survives a retry storm (5xx then 429 on edits) with exactly one card and no duplicate messages', async () => {
    const r = await ready()
    const app = await withApp(r, { autoAck: false })
    const n1 = await note(r, 'first')
    const n2 = await note(r, 'second')
    r.tg.fail('editMessageText', { status: 502 }, { status: 500 }, { status: 429, retryAfterS: 1 }, { status: 502 })
    for (const n of [n1, n2]) {
      app.report(n.id, 1, 'delivered')
      app.report(n.id, 1, 'shown')
    }
    await waitCard(r, n1, 'Shown to Abhi.')
    await waitCard(r, n2, 'Shown to Abhi.')
    expect(r.tg.sent).toHaveLength(2) // one card per note, never re-sent
    expect(cardsSent(r)).toBe(2)
  }, 20_000)

  it('words every state without overclaiming', () => {
    const store = new Store(':memory:')
    const base = { note_id: 'tg-1-2', session_id: 's', chat_id: 1, message_id: 2, sender_user_id: 1, sender_name: 'A', recipient_presenter_id: 'p', revision: 1, text: 'x', status_message_id: 3, created_at: 0, updated_at: 0 }
    const f = { recipient: 'Abhi', wasShown: false, sessionEnded: false, expireMinutes: 5 }
    expect(cardText({ ...base, state: 'withdrawn' }, f)).toBe('Withdrawn. It won’t be shown.')
    expect(cardText({ ...base, state: 'withdrawn' }, { ...f, wasShown: true })).toBe('Withdrawn and taken off Abhi’s lens.')
    expect(cardText({ ...base, state: 'expired' }, { ...f, sessionEnded: true })).toBe('Not shown: the talk ended.')
    expect(cardText({ ...base, state: 'expired' }, f)).toBe('Not shown: it waited over 5 minutes, so it’s too old now.')
    expect(cardText({ ...base, state: 'delivered', revision: 2 }, f)).toMatch(/^Updated\. On Abhi’s glasses/)
    expect(cardText({ ...base, state: 'hidden' }, f)).not.toMatch(/used it|read it|ignored it\b/)
    store.close()
  })
})

describe('T7 correct and withdraw', () => {
  it('an edit while showing sends a new revision to the glasses and says Updated', async () => {
    const r = await ready()
    const app = await withApp(r)
    const n = await note(r, 'Mention the pilt')
    app.report(n.id, 1, 'shown')
    await waitCard(r, n, 'Shown to Abhi.')
    r.tg.edit(ADHVIK, n.msg, 'Mention the pilot')
    await r.settle()
    await until('r2 relayed', () => app.notes(n.id).some(m => m.revision === 2 && m.text === 'Mention the pilot'))
    expect(r.svc.store.getNote(n.id)).toMatchObject({ revision: 2, text: 'Mention the pilot' })
    await waitCard(r, n, 'Updated. ')
    // An edit that doesn't change the text (formatting only) does nothing.
    r.tg.edit(ADHVIK, n.msg, 'Mention the pilot')
    await r.settle()
    expect(r.svc.store.getNote(n.id)?.revision).toBe(2)
  })

  it('an edit after the note was said is refused politely', async () => {
    const r = await ready()
    const app = await withApp(r)
    const n = await note(r, 'Mention the pilot')
    app.report(n.id, 1, 'spoken')
    await until('spoken', () => state(r, n.id) === 'spoken')
    r.tg.edit(ADHVIK, n.msg, 'Mention the pilot and the price')
    await r.settle()
    expect(r.tg.sent.at(-1)?.text).toBe(copy.editTooLate('spoken', 'Abhi'))
    expect(r.svc.store.getNote(n.id)?.revision).toBe(1)
  })

  it('the Withdraw button takes it off the lens; a second press is harmless', async () => {
    const r = await ready()
    const app = await withApp(r)
    const n = await note(r, 'Mention the pilot')
    app.report(n.id, 1, 'shown')
    await waitCard(r, n, 'Shown to Abhi.') // 👀 is on the teammate's message now
    await until('👀 reaction', () => r.tg.reactions.get(`${ADHVIK.id}:${n.msg}`) === '👀') // set right after the card edit
    r.tg.press(ADHVIK, n.card, `wd:${n.id}`)
    await r.settle()
    expect(state(r, n.id)).toBe('withdrawn')
    expect(r.tg.callsTo('answerCallbackQuery').at(-1)?.payload.text).toBe(copy.withdrawnOk)
    await until('app told', () => app.got.some(m => m.type === 'teammate_note_withdrawn' && m.note_id === n.id))
    await waitCard(r, n, 'Withdrawn and taken off Abhi’s lens.')
    await until('👀 removed', () => r.tg.reactions.get(`${ADHVIK.id}:${n.msg}`) === '') // cleared right after the card edit
    // The button is gone, but an old client can still send the press.
    r.tg.messages.set(`${ADHVIK.id}:${n.card}`, { text: 'old', buttons: [`wd:${n.id}`] })
    r.tg.press(ADHVIK, n.card, `wd:${n.id}`)
    await r.settle()
    expect(r.tg.callsTo('answerCallbackQuery').at(-1)?.payload.text).toBe('Already withdrawn.')
    expect(app.got.filter(m => m.type === 'teammate_note_withdrawn')).toHaveLength(1)
  })

  it('only the sender can withdraw', async () => {
    const r = await ready()
    await withApp(r)
    const n = await note(r, 'Mention the pilot')
    r.tg.push({ callback_query: { id: 'x1', from: { ...SAM, is_bot: false }, chat_instance: 'c', data: `wd:${n.id}`, message: { message_id: n.card, date: 0, chat: { id: SAM.id, type: 'private' }, text: 'card' } } })
    await r.settle()
    expect(r.tg.callsTo('answerCallbackQuery').at(-1)?.payload.text).toBe(copy.notYours)
    expect(state(r, n.id)).not.toBe('withdrawn')
  })

  it('/withdraw works as a reply to the note, as a reply to its card, and alone for the latest note', async () => {
    const r = await ready()
    await withApp(r)
    const a = await note(r, 'first')
    const b = await note(r, 'second')
    const c = await note(r, 'third')
    r.tg.text(ADHVIK, '/withdraw', { replyTo: a.msg })
    r.tg.text(ADHVIK, '/withdraw', { replyTo: b.card })
    await r.settle()
    expect([state(r, a.id), state(r, b.id), state(r, c.id)]).toEqual(['withdrawn', 'withdrawn', 'delivered'])
    r.tg.text(ADHVIK, '/withdraw')
    await r.settle()
    expect(state(r, c.id)).toBe('withdrawn')
    r.tg.text(ADHVIK, '/withdraw')
    await r.settle()
    expect(r.tg.sent.at(-1)?.text).toBe(copy.withdrawNothing)
  })

  it('withdrawing after it was said explains why nothing changes', async () => {
    const r = await ready()
    const app = await withApp(r)
    const n = await note(r, 'Mention the pilot')
    app.report(n.id, 1, 'spoken')
    await until('spoken', () => state(r, n.id) === 'spoken')
    r.tg.text(ADHVIK, '/withdraw', { replyTo: n.msg })
    await r.settle()
    expect(r.tg.sent.at(-1)?.text).toBe(copy.tooLate('spoken', 'Abhi'))
    expect(state(r, n.id)).toBe('spoken')
  })
})

describe('T8 lifecycle, expiry and outages', () => {
  it('End expires every queued note; their cards say the talk ended and nothing reaches the lens later', async () => {
    const r = await ready()
    const app = await withApp(r)
    const shown = await note(r, 'shown one')
    const q1 = await note(r, 'queued one')
    const q2 = await note(r, 'queued two')
    app.report(shown.id, 1, 'shown')
    await until('shown', () => state(r, shown.id) === 'shown')
    app.send({ type: 'session_closed', session_id: 's-1' })
    await until('ended', () => r.svc.store.getSession('s-1')?.state === 'ended')
    expect([state(r, q1.id), state(r, q2.id), state(r, shown.id)]).toEqual(['expired', 'expired', 'shown'])
    await waitCard(r, q1, 'Not shown: the talk ended.')
    await waitCard(r, q2, 'Not shown: the talk ended.')
    expect(r.tg.buttons(ADHVIK.id, q1.card)).toEqual([])
  })

  it('a note not shown within 5 minutes expires, is withdrawn from the app and never resent', async () => {
    const r = await ready()
    const app = await withApp(r)
    const old = await note(r, 'old tip')
    await until('delivered', () => state(r, old.id) === 'delivered')
    expect(r.svc.expireStale(Date.now() + 4 * 60_000)).toBe(0) // not yet
    expect(r.svc.expireStale(Date.now() + 5 * 60_000 + 1000)).toBe(1)
    expect(state(r, old.id)).toBe('expired')
    await until('withdrawn', () => app.got.some(m => m.type === 'teammate_note_withdrawn' && m.note_id === old.id && m.reason === 'expired'))
    await waitCard(r, old, 'Not shown: it waited over 5 minutes')
    // Reconnect: the expired note is withdrawn again, never sent as a note.
    app.drop()
    const back = await withApp(r)
    await sleep(300)
    expect(back.notes(old.id)).toHaveLength(0)
    expect(back.got.some(m => m.type === 'teammate_note_withdrawn' && m.note_id === old.id)).toBe(true)
  })

  it('a correction restarts the clock; a shown note never expires', async () => {
    const r = await ready()
    const app = await withApp(r)
    const shown = await note(r, 'shown one')
    app.report(shown.id, 1, 'shown')
    await until('shown', () => state(r, shown.id) === 'shown')
    expect(r.svc.expireStale(Date.now() + 60 * 60_000)).toBe(0)
    // A note waiting 4 minutes, then corrected: the new text gets its own 5 minutes.
    const waiting = await note(r, 'old txt')
    r.svc.store.db.prepare('UPDATE note_revisions SET at = at - 240000 WHERE note_id = ?').run(waiting.id)
    r.tg.edit(ADHVIK, waiting.msg, 'old text')
    await r.settle()
    expect(r.svc.store.getNote(waiting.id)?.revision).toBe(2)
    expect(r.svc.expireStale(Date.now() + 2 * 60_000)).toBe(0)
    expect(r.svc.expireStale(Date.now() + 5 * 60_000 + 1000)).toBe(1)
  })

  it('a relay outage with three notes delivers each once afterwards; one that expires meanwhile is never shown', async () => {
    const r = await ready()
    const a = await withApp(r)
    a.drop()
    await until('app gone', () => r.svc.health().apps === 0)
    const n1 = await note(r, 'one')
    const n2 = await note(r, 'two')
    const n3 = await note(r, 'three')
    for (const n of [n1, n2, n3]) expect(card(r, n)).toMatch(/^Can’t reach Abhi’s glasses/)
    // n3 is backdated so it expires during the outage.
    r.svc.store.db.prepare('UPDATE note_revisions SET at = at - 600000 WHERE note_id = ?').run(n3.id)
    expect(r.svc.expireStale()).toBe(1)
    const b = await withApp(r)
    await until('delivered', () => state(r, n1.id) === 'delivered' && state(r, n2.id) === 'delivered')
    await sleep(600)
    expect(b.notes(n1.id)).toHaveLength(1)
    expect(b.notes(n2.id)).toHaveLength(1)
    expect(b.notes(n3.id)).toHaveLength(0)
    await waitCard(r, n1, 'On Abhi’s glasses, waiting for a pause.')
    await waitCard(r, n3, 'Not shown: it waited over 5 minutes')
  })

  it('a Telegram outage: health says offline, cards catch up afterwards, no duplicate messages', async () => {
    const r = await ready()
    const app = await withApp(r, { autoAck: false })
    const n = await note(r, 'Mention the pilot')
    const sentBefore = r.tg.sent.length
    r.tg.offline = true
    app.report(n.id, 1, 'delivered')
    app.report(n.id, 1, 'shown')
    await until('offline', () => r.svc.health().telegram === 'offline', 5000)
    expect(state(r, n.id)).toBe('shown') // the lens side keeps working
    r.tg.offline = false
    await waitCard(r, n, 'Shown to Abhi.')
    await until('online', () => r.svc.health().telegram === 'ok', 8000)
    expect(r.tg.sent.length).toBe(sentBefore)
  }, 20_000)

  it('a service restart mid-session keeps notes, catches up cards and lets the app resume', async () => {
    const r = await ready()
    const app = await withApp(r, { autoAck: false })
    const n = await note(r, 'Mention the pilot')
    app.report(n.id, 1, 'delivered')
    await waitCard(r, n, 'On Abhi’s glasses, waiting for a pause.')
    const svc = await r.restart(() => {
      // Something changed while the service was down (the card couldn't be told).
      const db = new Store(r.config.dbPath)
      db.setNoteState(n.id, 'shown', 'app')
      db.close()
    })
    await waitCard(r, n, 'Shown to Abhi.')
    const back = await fakeApp(svc.port, TALK)
    await until('ready', () => back.got.some(m => m.type === 'relay_ready'))
    expect(back.notes(n.id)).toHaveLength(1) // resent once so a restarted app has it; same revision is a no-op
    expect(r.tg.sent).toHaveLength(1)
  })
})
