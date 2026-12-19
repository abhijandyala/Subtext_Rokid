// Live (Dec 19): a question the talk's materials can't answer is asked of the team on Telegram.
// speech-service sends question_asked (once when heard, again with the same question_id when the AI
// answer settles); with forward=true we message the talk's paired teammates, the question only.
import { afterEach, describe, expect, it } from 'vitest'
import { WebSocketServer, type WebSocket } from 'ws'
import { copy } from '../src/copy.ts'
import { createInvite, joinWithInvite } from '../src/pairing.ts'
import { FORWARD_EVERY_MS, MAX_WAITING, QUESTION_MAX_CHARS, QuestionForwarder, questionLine } from '../src/questions.ts'
import { Store } from '../src/store.ts'
import { running, until, type Running } from './helpers.ts'

const SAM = { id: 601, first_name: 'Sam' }
const KIM = { id: 602, first_name: 'Kim' }
const ABHI = { id: 603, first_name: 'Abhi' } // the speaker's own account

function q(extra: Record<string, unknown> = {}) {
  return { v: 0, type: 'question_asked', msg_id: `q-${Math.random()}`, session_id: 's-1', question_id: 'q1', text: 'What does it cost per seat?', asked_ms: 61_000, speaker: 'other', answer: null, answer_source: null, forward: true, ...extra }
}

function world(opts: { api?: 'none' | 'failFirst'; askTeam?: boolean } = {}) {
  const store = new Store(':memory:')
  store.upsertTalk('talk-1', 'Pitch')
  store.upsertPresenter({ presenter_id: 'p-abhi', talk_id: 'talk-1', name: 'Abhi', wears_glasses: true })
  store.upsertPresenter({ presenter_id: 'p-sam', talk_id: 'talk-1', name: 'Sam', wears_glasses: false })
  store.startSession('s-1', 'talk-1')
  const pair = (u: { id: number; first_name: string }) => joinWithInvite(store, createInvite(store, { talk_id: 'talk-1', recipient_presenter_id: 'p-abhi' }).token, { id: u.id, chat_id: u.id, first_name: u.first_name })
  const sent: Array<{ chat_id: number; text: string }> = []
  let fails = opts.api === 'failFirst' ? 1 : 0
  const api = {
    sendMessage: async (chat_id: number | string, text: string) => {
      if (fails > 0) {
        fails--
        throw new Error('Network request for sendMessage failed')
      }
      sent.push({ chat_id: Number(chat_id), text })
      return { message_id: sent.length } as never
    },
  }
  const logs: string[] = []
  let now = 1_000_000
  // Fake timers: what the forwarder scheduled, run by hand.
  const timers: Array<{ fn: () => void; ms: number; cancelled: boolean }> = []
  const schedule = (fn: () => void, ms: number) => {
    const t = { fn, ms, cancelled: false }
    timers.push(t)
    return () => void (t.cancelled = true)
  }
  /** Run the timers due now (as setTimeout would), then let their sends finish. */
  const fire = async () => {
    for (const t of timers.splice(0)) if (!t.cancelled) t.fn()
    await new Promise(r => setTimeout(r, 0))
  }
  const fwd = new QuestionForwarder({ store, api: opts.api === 'none' ? null : api, log: l => logs.push(l), askTeam: () => opts.askTeam ?? true, now: () => now, schedule })
  return { store, pair, sent, logs, fwd, timers, fire, tick: (ms: number) => (now += ms) }
}

describe('QuestionForwarder', () => {
  it('asks each paired teammate, the question only, and never the speaker’s own account', async () => {
    const w = world()
    w.pair(SAM)
    w.pair(KIM)
    w.pair(ABHI)
    w.store.insertSpeakerInvite({ token: 'spk-1', talk_id: 'talk-1', presenter_id: 'p-abhi', created_at: Date.now(), expires_at: Date.now() + 60_000 })
    w.store.linkSpeaker('spk-1', { telegram_user_id: ABHI.id, chat_id: ABHI.id, name: 'Abhi' })
    await w.fwd.handle(q({ answer: 'About 40 dollars a seat', answer_source: 'ai' }))
    expect(w.sent.map(m => m.chat_id).sort()).toEqual([SAM.id, KIM.id])
    expect(w.sent[0].text).toBe('Question for Abhi: “What does it cost per seat?”\nReply here and your answer shows on the lens.')
    expect(w.sent[0].text).toBe(copy.questionForTeam('Abhi', 'What does it cost per seat?'))
    // Never the answer the lens shows (no teammate path reaches facts), and no question text in the logs.
    for (const m of w.sent) expect(m.text).not.toMatch(/40|dollar/)
    expect(w.logs.join('\n')).not.toContain('cost per seat')
    expect(w.logs.at(-1)).toContain('sent to 2 of 2 teammate(s)')
  })

  it('forward=false sends nothing; the same question_id later with forward=true is sent once', async () => {
    const w = world()
    w.pair(SAM)
    await w.fwd.handle(q({ forward: false }))
    expect(w.sent).toHaveLength(0)
    await w.fwd.handle(q({ forward: true }))
    await w.fwd.handle(q({ forward: true }))
    w.tick(FORWARD_EVERY_MS * 3)
    await w.fwd.handle(q({ forward: true, answer: 'x', answer_source: 'ai' }))
    expect(w.sent).toHaveLength(1)
    expect(w.fwd.count).toBe(1)
  })

  it('at most one forward per 10 s per session; a question held back waits and goes out when the window opens', async () => {
    const w = world()
    w.pair(SAM)
    await w.fwd.handle(q({ question_id: 'q1' }))
    w.tick(FORWARD_EVERY_MS - 1)
    await w.fwd.handle(q({ question_id: 'q2', text: 'Who are your competitors?' }))
    await w.fwd.handle(q({ question_id: 'q3', text: 'When do you launch?' }))
    // The AI-resolution repeat of a waiting question doesn't queue it twice.
    await w.fwd.handle(q({ question_id: 'q2', text: 'Who are your competitors?' }))
    expect(w.sent).toHaveLength(1)
    expect(w.logs.filter(l => /q2 waiting: another went out/.test(l))).toHaveLength(1)
    // One wake-up, timed for the end of the window.
    expect(w.timers.map(t => t.ms)).toEqual([1])
    w.tick(1)
    await w.fire()
    expect(w.sent.map(m => m.text)).toEqual([copy.questionForTeam('Abhi', 'What does it cost per seat?'), copy.questionForTeam('Abhi', 'Who are your competitors?')])
    // q3 waits a full window more: never two within 10 s.
    expect(w.timers.map(t => t.ms)).toEqual([FORWARD_EVERY_MS])
    w.tick(FORWARD_EVERY_MS)
    await w.fire()
    expect(w.sent).toHaveLength(3)
    expect(w.sent[2].text).toBe(copy.questionForTeam('Abhi', 'When do you launch?'))
    expect(w.timers).toHaveLength(0)
    // Repeats of sent questions do nothing.
    w.tick(FORWARD_EVERY_MS)
    await w.fwd.handle(q({ question_id: 'q2', text: 'Who are your competitors?' }))
    await w.fwd.handle(q({ question_id: 'q3', text: 'When do you launch?' }))
    expect(w.sent).toHaveLength(3)
    // Another session is not held back by this one.
    w.store.startSession('s-2', 'talk-1')
    await w.fwd.handle(q({ session_id: 's-2', question_id: 'q1' }))
    expect(w.sent).toHaveLength(4)
    expect(w.fwd.count).toBe(4)
  })

  it('a waiting question is dropped if the pitch ended meanwhile, at most MAX_WAITING wait, and stop() cancels', async () => {
    let w = world()
    w.pair(SAM)
    await w.fwd.handle(q({ question_id: 'q1' }))
    await w.fwd.handle(q({ question_id: 'q2' }))
    w.store.endSession('s-1')
    w.tick(FORWARD_EVERY_MS)
    await w.fire()
    expect(w.sent).toHaveLength(1)
    expect(w.logs.at(-1)).toMatch(/q2 for s-1 not forwarded: no live pitch/)

    w = world()
    w.pair(SAM)
    await w.fwd.handle(q({ question_id: 'q0' }))
    for (let i = 1; i <= MAX_WAITING + 1; i++) await w.fwd.handle(q({ question_id: `q${i}` }))
    expect(w.logs.at(-1)).toMatch(new RegExp(`q${MAX_WAITING + 1} not forwarded: ${MAX_WAITING} questions already waiting`))
    w.fwd.stop()
    w.tick(FORWARD_EVERY_MS)
    await w.fire()
    expect(w.sent).toHaveLength(1)
  })

  it('names the presenter wearing the glasses, even to a teammate whose notes go to another presenter', async () => {
    const w = world()
    w.store.setTalkPlan('talk-1', { time_limit_s: null, wearer_presenter_id: 'p-abhi' })
    joinWithInvite(w.store, createInvite(w.store, { talk_id: 'talk-1', recipient_presenter_id: 'p-sam' }).token, { id: KIM.id, chat_id: KIM.id, first_name: KIM.first_name })
    await w.fwd.handle(q())
    expect(w.sent).toEqual([{ chat_id: KIM.id, text: copy.questionForTeam('Abhi', 'What does it cost per seat?') }])
  })

  it('logs and skips with no teammate paired, the bot off, asking the team off, or no live pitch', async () => {
    let w = world()
    w.pair(ABHI)
    w.store.insertSpeakerInvite({ token: 'spk-1', talk_id: 'talk-1', presenter_id: 'p-abhi', created_at: Date.now(), expires_at: Date.now() + 60_000 })
    w.store.linkSpeaker('spk-1', { telegram_user_id: ABHI.id, chat_id: ABHI.id, name: 'Abhi' })
    await w.fwd.handle(q())
    expect(w.sent).toHaveLength(0)
    expect(w.logs.at(-1)).toMatch(/no teammate is paired/)

    w = world({ api: 'none' })
    w.pair(SAM)
    await w.fwd.handle(q())
    expect(w.logs.at(-1)).toMatch(/the bot is off/)

    w = world({ askTeam: false })
    w.pair(SAM)
    await w.fwd.handle(q())
    expect(w.sent).toHaveLength(0)
    expect(w.logs.at(-1)).toMatch(/asking the team is off/)

    w = world()
    w.pair(SAM)
    w.store.revokePairing(SAM.id, 'phone')
    await w.fwd.handle(q())
    expect(w.logs.at(-1)).toMatch(/no teammate is paired/)

    w = world()
    w.pair(SAM)
    w.store.endSession('s-1')
    await w.fwd.handle(q())
    await w.fwd.handle(q({ session_id: 'never-started' }))
    await w.fwd.handle(q({ text: '   ' }))
    expect(w.sent).toHaveLength(0)
    expect(w.logs.filter(l => /no live pitch/.test(l))).toHaveLength(2)
    expect(w.logs.at(-1)).toMatch(/missing fields/)
  })

  it('one teammate’s failed send doesn’t stop the others, and is not retried', async () => {
    const w = world({ api: 'failFirst' })
    w.pair(SAM)
    w.pair(KIM)
    await w.fwd.handle(q())
    expect(w.sent).toHaveLength(1)
    expect(w.logs.some(l => /q1 to user \d+ failed/.test(l))).toBe(true)
    expect(w.logs.at(-1)).toContain('sent to 1 of 2 teammate(s)')
    w.tick(FORWARD_EVERY_MS)
    await w.fwd.handle(q())
    expect(w.sent).toHaveLength(1)
  })

  it('tidies the question to one line and cuts a long one', () => {
    expect(questionLine('  What\n does   it cost?  ')).toBe('What does it cost?')
    const long = questionLine('why '.repeat(200))
    expect(long.length).toBeLessThanOrEqual(QUESTION_MAX_CHARS)
    expect(long.endsWith('…')).toBe(true)
  })
})

// ── end to end: speech-service → here → Telegram → a teammate's reply → the glasses ──
type Msg = Record<string, unknown> & { type: string; msg_id: string }
const servers: WebSocketServer[] = []
afterEach(async () => {
  for (const s of servers.splice(0)) await new Promise(r => (s.clients.forEach(c => c.terminate()), s.close(r)))
})

async function fakeSpeech() {
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  servers.push(wss)
  await new Promise(r => wss.once('listening', r))
  const got: Msg[] = []
  let sock: WebSocket | null = null
  let n = 0
  const send = (body: Record<string, unknown>) => sock!.send(JSON.stringify({ v: 0, msg_id: `svc-q-${++n}`, ...body }))
  const status = (extra: Record<string, unknown> = {}) => send({ type: 'device_status', connected: true, device: { device_id: 'rokid-test', agent_version: 'rokid-1.2.0' }, ...extra })
  wss.on('connection', ws => {
    sock = ws
    ws.on('message', d => {
      const m = JSON.parse(d.toString()) as Msg
      got.push(m)
      if (m.type === 'controller_hello') status({ phase: 'idle' })
    })
  })
  return { url: `ws://127.0.0.1:${(wss.address() as { port: number }).port}/prep`, got, of: (t: string) => got.filter(m => m.type === t), connected: () => sock?.readyState === 1, send, status }
}

async function call(r: Running, method: string, path: string, body?: unknown) {
  const res = await fetch(`http://127.0.0.1:${r.svc.port}${path}`, { method, headers: { authorization: `Bearer ${r.svc.ownerToken}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  return { status: res.status, json: res.status === 204 ? null : ((await res.json()) as Record<string, any>) }
}

describe('questions on a live Rokid pitch', () => {
  async function live() {
    const speech = await fakeSpeech()
    const r = await running({ prepUrl: speech.url, seedDemo: false })
    await until('controller link', () => speech.connected() && r.svc.prep.state === 'connected' && r.svc.glasses.view().seen_at !== null)
    await call(r, 'PUT', '/talks/talk-1', { title: 'Pitch', presenters: [{ presenter_id: 'p1', name: 'Abhi', wears_glasses: true }, { presenter_id: 'p2', name: 'Sam', wears_glasses: false }] })
    const s = r.svc.store
    joinWithInvite(s, createInvite(s, { talk_id: 'talk-1', recipient_presenter_id: 'p1' }).token, { id: SAM.id, chat_id: SAM.id, first_name: SAM.first_name })
    const res = await call(r, 'POST', '/talks/talk-1/glasses/start')
    const sid = res.json!.session_id as string
    await until('device_start', () => speech.of('device_start').some(m => m.session_id === sid))
    speech.status({ phase: 'live', session_id: sid, talk_id: 'talk-1' })
    await until('live', () => r.svc.glasses.view('talk-1').run?.state === 'live')
    return { r, speech, sid }
  }

  it('asks the team on Telegram; a reply to it becomes a note that reaches the glasses; the phone mirror shows the clock and the question', async () => {
    const { r, speech, sid } = await live()
    speech.send({ type: 'session_clock', session_id: sid, elapsed_ms: 0, time_limit_s: 180, phase: 'talk' })
    speech.send({ type: 'question_asked', session_id: sid, question_id: 'q1', text: 'What is the churn rate?', asked_ms: 90_000, speaker: 'other', answer: null, answer_source: null, forward: false })
    speech.send({ type: 'session_clock', session_id: sid, elapsed_ms: 91_000, time_limit_s: 180, phase: 'qa', phase_started_ms: 88_000 })
    // The AI couldn't answer from the materials: ask the team.
    speech.send({ type: 'question_asked', session_id: sid, question_id: 'q1', text: 'What is the churn rate?', asked_ms: 90_000, speaker: 'other', answer: 'Not in your materials · asked your team', answer_source: null, forward: true })
    speech.send({ type: 'question_asked', session_id: sid, question_id: 'q1', text: 'What is the churn rate?', asked_ms: 90_000, speaker: 'other', answer: null, answer_source: null, forward: true })
    await until('asked', () => r.tg.sent.some(m => m.chat_id === SAM.id && m.text.startsWith('Question for')))
    const asked = r.tg.sent.filter(m => m.chat_id === SAM.id && m.text.startsWith('Question for'))
    expect(asked.map(m => m.text)).toEqual([copy.questionForTeam('Abhi', 'What is the churn rate?')])

    // The phone's lens mirror has the clock and the question, in order.
    await until('mirrored', () => r.svc.glasses.talkView('talk-1', 0).events.length >= 5)
    const types = (await call(r, 'GET', '/talks/talk-1/glasses?since=0')).json!.events.map((e: any) => e.msg.type)
    expect(types).toEqual(['session_clock', 'question_asked', 'session_clock', 'question_asked', 'question_asked'])
    const clock = r.svc.glasses.talkView('talk-1', 0).events[2].msg
    expect(clock).toMatchObject({ type: 'session_clock', phase: 'qa', phase_started_ms: 88_000, time_limit_s: 180 })

    // Sam replies to the question in that chat (Telegram's reply): an ordinary teammate note.
    r.tg.text(SAM, '2% a month, says the board deck', { replyTo: asked[0].message_id })
    await r.settle()
    await until('to the glasses', () => speech.of('teammate_note').some(m => m.session_id === sid))
    expect(speech.of('teammate_note')[0]).toMatchObject({ session_id: sid, text: '2% a month, says the board deck', sender: { name: 'Sam' }, recipient_presenter_id: 'p1' })
    expect(r.svc.questions.count).toBe(1)
    expect(r.logs.join('\n')).not.toContain('churn')
  })

  it('a question for a pitch with asking the team off in its settings is not forwarded', async () => {
    const { r, speech, sid } = await live()
    const current = (await call(r, 'GET', '/talks/talk-1/settings')).json!.settings
    expect((await call(r, 'PUT', '/talks/talk-1/settings', { settings: { ...current, cues: { ...current.cues, ask_team: false } } })).status).toBe(200)
    speech.send({ type: 'question_asked', session_id: sid, question_id: 'q9', text: 'Any revenue yet?', asked_ms: 1, speaker: 'other', answer: null, answer_source: null, forward: true })
    await until('logged', () => r.logs.some(l => l.includes('q9 not forwarded: asking the team is off')))
    expect(r.tg.sent.filter(m => m.text.startsWith('Question for'))).toHaveLength(0)
  })
})
