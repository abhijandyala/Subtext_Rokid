// Dec 19 through the server: session_clock to the glasses that draw it (and always to the controller),
// again for a page that reattaches; question_asked to the controller only.
import { afterEach, describe, expect, it } from 'vitest'
import { fileURLToPath } from 'node:url'
import WebSocket from 'ws'
import { encodeAudioFrame, msToSamples, validateMessage, type ContractMessage } from '../src/contract'
import { NO_LIMITS } from '../src/limits'
import { ScriptedTranscriber } from '../src/live/transcriber'
import { drawsClock, startServer } from '../src/server'

const fixture = fileURLToPath(new URL('../fixtures/demo-talk.json', import.meta.url))
let server: Awaited<ReturnType<typeof startServer>> | undefined
const sockets: WebSocket[] = []
afterEach(async () => {
  for (const ws of sockets.splice(0)) ws.terminate()
  await server?.close()
  server = undefined
})

async function start() {
  server = await startServer({
    port: 0,
    preload: [fixture],
    ai: false,
    token: undefined,
    forgetMs: 60_000,
    limits: { ...NO_LIMITS },
    log: () => {},
    reattachMs: 5_000,
    makeTranscriber: () => new ScriptedTranscriber([{ start_ms: 500, end_ms: 2000, text: 'Who are your competitors?', speaker: 'other' }]),
  })
  return server
}

interface Client {
  ws: WebSocket
  got: ContractMessage[]
  send: (m: Record<string, unknown>) => void
  of: <T extends ContractMessage['type']>(type: T) => Array<Extract<ContractMessage, { type: T }>>
}
let n = 0
function open(port: number): Promise<Client> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://localhost:${port}/session`)
    sockets.push(ws)
    const got: ContractMessage[] = []
    ws.on('message', (d, bin) => !bin && got.push(JSON.parse(String(d))))
    ws.on('open', () => resolve({ ws, got, send: m => ws.send(JSON.stringify({ v: 0, msg_id: `qd-${++n}`, ...m })), of: type => got.filter(m => m.type === type) as never }))
    ws.on('error', reject)
  })
}
const waitFor = async (check: () => unknown, ms = 3000) => {
  for (let t = 0; t < ms && !check(); t += 20) await new Promise(r => setTimeout(r, 20))
  if (!check()) throw new Error(`timed out waiting for ${check.toString()}`)
}
const hello = (agent_version: string, device_id = 'rokid-q') => ({ type: 'device_hello', device_id, agent_version, settings_support: true, battery: 80, screen: { w: 480, h: 352 } })
const sessionStart = (session_id: string, extra: Record<string, unknown> = {}) => ({ type: 'session_start', talk_id: 'talk-demo', session_id, started_wall: new Date().toISOString(), audio: { encoding: 's16le', sample_rate: 16000, channels: 1 }, mic_source: 'glasses', ...extra })
function frame(t: number, seq: number, speech: boolean) {
  const pcm = new Uint8Array(3200)
  const view = new DataView(pcm.buffer)
  for (let i = 0; i < 1600; i++) view.setInt16(i * 2, speech ? (i % 2 ? 3000 : -3000) : 0, true)
  return encodeAudioFrame({ source: 'glasses', speakerRole: 'other', direction: null, segmentId: 0, seq, sampleOffset: msToSamples(t), capturedMs: t }, pcm)
}

/** Controller and glasses (of a given build); the phone starts a pitch. */
async function pitch(agent: string, session_id: string) {
  const s = await start()
  const phone = await open(s.port)
  phone.send({ type: 'controller_hello', name: 'notes-service' })
  await waitFor(() => phone.of('device_status').length === 1)
  const glasses = await open(s.port)
  glasses.send(hello(agent))
  await waitFor(() => phone.of('device_status').at(-1)?.connected)
  phone.send({ type: 'device_start', talk_id: 'talk-demo', session_id, settings: { cues: { wait_ms: 1000, min_gap_s: 0 } } })
  await waitFor(() => glasses.of('device_start').length === 1)
  glasses.send(sessionStart(session_id))
  await waitFor(() => phone.of('device_status').at(-1)?.phase === 'live')
  return { s, phone, glasses }
}

describe('drawsClock', () => {
  it('rokid-1.4.0 and later, and every other agent', () => {
    expect(drawsClock('rokid-1.3.1')).toBe(false)
    expect(drawsClock('rokid-1.2.0')).toBe(false)
    expect(drawsClock('rokid-1.4.0')).toBe(true)
    expect(drawsClock('rokid-2.0.0')).toBe(true)
    expect(drawsClock('even-g2-0.9')).toBe(true)
    expect(drawsClock(undefined)).toBe(true)
  })
})

describe('session_clock and question_asked through the server', () => {
  it('a rokid-1.3 page gets no clock; the controller does', async () => {
    const { phone, glasses } = await pitch('rokid-1.3.1', 's-old')
    await waitFor(() => phone.of('session_clock').length === 1)
    expect(phone.of('session_clock')[0]).toMatchObject({ session_id: 's-old', elapsed_ms: 0, time_limit_s: 180, phase: 'talk' })
    await new Promise(r => setTimeout(r, 50))
    expect(glasses.of('session_clock')).toEqual([])
  })

  it('a rokid-1.4 page gets the clock at Start and again when it reattaches; question_asked stays with the controller', async () => {
    const { s, phone, glasses } = await pitch('rokid-1.4.0', 's-new')
    await waitFor(() => glasses.of('session_clock').length === 1)
    expect(glasses.of('session_clock')[0].msg_id).toBe(phone.of('session_clock')[0].msg_id)

    // Someone asks; the deck can't answer: the controller hears it, the glasses don't.
    for (let t = 0, seq = 0; t < 4000; t += 100, seq++) glasses.ws.send(frame(t, seq, t >= 500 && t < 2000))
    await waitFor(() => phone.of('question_asked').length === 1)
    expect(phone.of('question_asked')[0]).toMatchObject({ session_id: 's-new', question_id: 'q-1', text: 'Who are your competitors?', speaker: 'other', answer: null, forward: true })
    expect(glasses.of('question_asked')).toEqual([])
    expect(glasses.of('cue_show').some(c => c.text === 'Not in your materials. Your team has the question.')).toBe(true)

    // The page closes and a new one rejoins: it gets the clock where the pitch is now.
    glasses.ws.close()
    await waitFor(() => phone.of('device_status').at(-1)?.connected === false)
    const again = await open(s.port)
    again.send(hello('rokid-1.4.0', 'rokid-q2'))
    await waitFor(() => again.of('device_start').length === 1)
    again.send({ ...sessionStart('s-new'), resumed: 'app_restart' })
    await waitFor(() => again.of('session_clock').length === 1)
    expect(again.of('session_clock')[0]).toMatchObject({ session_id: 's-new', phase: 'talk', time_limit_s: 180 })
    expect(again.of('session_clock')[0].elapsed_ms).toBeGreaterThanOrEqual(4000)
    for (const m of [...phone.got, ...again.got]) expect(validateMessage(m), m.type).toMatchObject({ ok: true })
  })
})
