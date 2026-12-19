#!/usr/bin/env node
// Rokid relay simulation: phone → notes-service → speech-service → glasses, all the real code, no paid APIs.
//
//   npm run sim:rokid                       (from the repo root; same as `node scripts/sim-rokid-relay.mjs`)
//   npm run sim:rokid -- --verbose          (also print the services' own [device]/[session]/[glasses] log lines)
//   SUBTEXT_TOKEN=… npm run sim:rokid -- --server wss://<speech-service host>
//                                           (an external speech-service instead of a local one; at most 8 s of audio)
//
// What runs, in this one process (TypeScript through speech-service's tsx, as its own npm scripts do;
// the script re-runs itself under tsx when started with plain node):
//   - speech-service: startServer() on a free port with a random test token, the demo talk fixture preloaded,
//     public limits (as on Railway), no Deepgram: a ScriptedTranscriber turns the audio clock into scripted
//     words, so pauses (from the real VAD on the synthetic PCM) produce real cues;
//   - notes-service: startService() on a temp database and the fake Telegram Bot API (tools/fake-telegram),
//     its PrepLink pointed at that speech-service with the test token; the phone uses its owner token;
//   - the glasses: glasses-rokid/lib/live.ts LiveSession in standby, on a `ws` socket, real timers, 16 kHz s16le
//     PCM in 250 ms chunks (voiced bursts and near-silence), recycled to a fresh standby after each pitch the
//     way pages/cue/index.ink does;
//   - the phone: glasses-app/src/phone/api.ts PhoneApi, and glasses-state.ts (startState, trackLive,
//     GlassesMirror) exactly as the Start tab and the glasses live screen use them.
// Pitch 6 (Dec 19) runs a 4 s time limit and a script with questions: the corner timer, the over-time
// reminder, ANSWER cues, question_asked to notes-service and on to a paired teammate on Telegram, the
// teammate's reply on the lens, and Q&A (steady line cleared, clock phase qa).
// It prints a timeline (ms since start: who → who: message) and a PASS/FAIL table, and exits 1 on any FAIL.
// Tokens are never printed.
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'

const root = fileURLToPath(new URL('..', import.meta.url))
const args = process.argv.slice(2)

// ---- run under tsx (speech-service imports TypeScript without extensions) ------------------------
if (!process.env.SIM_ROKID_TSX) {
  const tsx = join(root, 'speech-service/node_modules/.bin/tsx')
  const child = spawn(tsx, [fileURLToPath(import.meta.url), ...args], { stdio: 'inherit', env: { ...process.env, SIM_ROKID_TSX: '1' } })
  child.on('exit', code => process.exit(code ?? 1))
  child.on('error', err => {
    console.error(`couldn't start tsx (${err.message}); run \`npm install\` in speech-service first`)
    process.exit(1)
  })
} else {
  await main()
}

async function main() {
  const opt = name => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : undefined)
  const external = opt('server')
  const verbose = args.includes('--verbose')
  if (args.includes('--server') && !/^wss?:\/\/[^\s/]+/.test(external ?? '')) die('--server needs a ws:// or wss:// URL')
  if (external && !process.env.SUBTEXT_TOKEN?.trim()) die('--server needs the speech-service token in SUBTEXT_TOKEN')
  // Nothing paid, ever: the local speech-service must not find a key in this process's environment.
  for (const k of ['DEEPGRAM_API_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY']) delete process.env[k]

  const require = createRequire(join(root, 'speech-service/package.json'))
  const WebSocket = require('ws')
  const imp = p => import(pathToFileURL(join(root, p)).href)
  const { startServer } = await imp('speech-service/src/server.ts')
  const { ScriptedTranscriber } = await imp('speech-service/src/live/transcriber.ts')
  const { startService } = await imp('notes-service/src/service.ts')
  const { FakeTelegram } = await imp('notes-service/tools/fake-telegram/server.ts')
  const { createInvite, joinWithInvite } = await imp('notes-service/src/pairing.ts')
  const { LiveSession } = await imp('glasses-rokid/lib/live.ts')
  const { AGENT_VERSION } = await imp('glasses-rokid/lib/config.ts')
  const { shapeView, lensLook } = await imp('glasses-rokid/lib/lens-settings.ts')
  const { PhoneApi, ApiError } = await imp('glasses-app/src/phone/api.ts')
  const { startState, trackLive, GlassesMirror, NEW_TRACK, questionCard } = await imp('glasses-app/src/phone/glasses-state.ts')
  const { presetSettings } = await imp('glasses-app/src/contract/settings.ts')

  // ---- timeline and results ----------------------------------------------------------------------
  const t0 = Date.now()
  const timeline = []
  const say = (who, what) => timeline.push(`${String(Date.now() - t0).padStart(7)} ms  ${who.padEnd(17)} ${what}`)
  const results = []
  const check = (name, ok, detail = '') => {
    results.push({ name, ok: !!ok, detail })
    say('CHECK', `${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`)
    return !!ok
  }
  const sleep = ms => new Promise(r => setTimeout(r, ms))
  const waitFor = async (what, fn, ms) => {
    const end = Date.now() + ms
    for (;;) {
      const v = await fn()
      if (v) return v
      if (Date.now() > end) throw new Error(`timed out after ${ms} ms: ${what}`)
      await sleep(50)
    }
  }
  const brief = m => {
    switch (m.type) {
      case 'device_status':
        return `device_status connected=${m.connected} phase=${m.phase ?? '-'}${m.session_id ? ` ${m.session_id}` : ''}${m.error ? ` error=${m.error} about=${m.about_session_id}` : ''}`
      case 'device_start':
        return `device_start ${m.session_id} talk=${m.talk_id} preset=${m.settings?.preset} wait=${m.settings?.cues?.wait_ms}`
      case 'session_start':
        return `session_start ${m.session_id}${m.resumed ? ` resumed=${m.resumed}` : ''}${m.settings ? ` settings=${m.settings.preset}` : ''}`
      case 'device_hello':
        return `device_hello ${m.device_id} ${m.agent_version} battery=${m.battery ?? '-'}`
      case 'cue_show':
        return `cue_show "${m.label ? `${m.label}: ` : ''}${m.text}" (${m.cue_type ?? m.kind ?? ''})`
      case 'lens_action':
        return `lens_action ${m.action} ${m.session_id}`
      case 'session_review':
        return `session_review ${m.session_id}`
      case 'session_clock':
        return `session_clock phase=${m.phase} elapsed=${m.elapsed_ms} limit=${m.time_limit_s ?? '-'}${m.phase_started_ms !== undefined ? ` qa_from=${m.phase_started_ms}` : ''}`
      case 'question_asked':
        return `question_asked ${m.question_id} "${m.text}" ${m.speaker} answer=${m.answer_source ?? '-'} forward=${m.forward}`
      case 'next_line':
        return `next_line ${m.text === null ? '(cleared)' : `"${m.text}"`}`
      default:
        return `${m.type}${m.session_id && !['transcript_update', 'pause_start', 'pause_end', 'cue_clear'].includes(m.type) ? ` ${m.session_id}` : ''}`
    }
  }

  const tmp = mkdtempSync(join(tmpdir(), 'sim-rokid-'))
  const cleanups = []
  const finish = async () => {
    for (const c of cleanups.splice(0).reverse()) {
      try {
        await c()
      } catch {
        // best effort
      }
    }
    rmSync(tmp, { recursive: true, force: true })
  }

  // ---- 1. speech-service ---------------------------------------------------------------------------
  // The scripted words line up with the synthetic speech below (audio ms since Start).
  // Pitch 6 (Q&A) swaps both for its own script before it starts.
  let SPEECH = [
    [500, 3000],
    [5000, 6000],
  ]
  let SCRIPT = [
    { start_ms: 500, end_ms: 3000, text: 'We signed our first customer in', speaker: 'wearer' },
    { start_ms: 5000, end_ms: 6000, text: 'two days.', speaker: 'wearer' },
  ]
  const token = external ? process.env.SUBTEXT_TOKEN.trim() : randomBytes(24).toString('base64url')
  const serviceLog = []
  let speechUrl = external?.replace(/\/+$/, '')
  if (!external) {
    const speech = await startServer({
      port: 0,
      host: '127.0.0.1',
      preload: [join(root, 'speech-service/fixtures/demo-talk.json')],
      ai: false,
      token,
      log: l => {
        serviceLog.push(l)
        if (verbose ? /\[(device|session|limits|auth)\]/.test(l) : /\[(device|limits|auth)\]/.test(l)) say('  speech log', l)
      },
      makeTranscriber: () => new ScriptedTranscriber(SCRIPT.map(l => ({ ...l }))),
    })
    cleanups.push(() => speech.close())
    speechUrl = `ws://127.0.0.1:${speech.port}`
    say('setup', `speech-service on ${speechUrl} (scripted transcriber, public limits, test token)`)
  } else {
    say('setup', `external speech-service ${new URL(speechUrl).host} (token from SUBTEXT_TOKEN, at most 8 s audio)`)
  }

  // ---- 2. notes-service ----------------------------------------------------------------------------
  const BOT = '123456:fake-sim-token'
  const tg = await new FakeTelegram(BOT).start()
  cleanups.push(() => tg.stop())
  const svc = await startService(
    { token: BOT, apiRoot: tg.url, dbPath: join(tmp, 'notes.db'), port: 0, host: '127.0.0.1', pollTimeoutS: 1, prepUrl: `${speechUrl}/prep`, prepToken: token },
    {
      log: l => {
        serviceLog.push(l)
        if (verbose ? /\[(glasses|prep)\]/.test(l) : /\[glasses\]/.test(l)) say('  notes log', l)
      },
    },
  )
  cleanups.push(() => svc.stop())
  say('setup', `notes-service on http://127.0.0.1:${svc.port} (temp db, fake Telegram)`)
  // Taps on notes ↔ speech (the PrepLink hooks call these methods).
  const relay = svc.glasses
  const origStatus = relay.deviceStatus.bind(relay)
  relay.deviceStatus = m => (say('speech → notes', brief(m)), origStatus(m))
  const origMirror = relay.mirror.bind(relay)
  relay.mirror = m => (say('speech → notes', `mirror ${brief(m)}`), origMirror(m))
  const origSend = svc.prep.sendDevice.bind(svc.prep)
  svc.prep.sendDevice = m => {
    const ok = origSend(m)
    say('notes → speech', `${brief(m)}${ok ? '' : ' (NOT SENT: link down)'}`)
    return ok
  }
  // Every question_asked notes-service handles (the controller's copy, for Telegram).
  const asked = []
  const origAsked = svc.questions.handle.bind(svc.questions)
  svc.questions.handle = m => {
    asked.push(m)
    return origAsked(m)
  }

  // ---- 3. the glasses ------------------------------------------------------------------------------
  const clock = { now: () => Date.now(), setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: t => clearTimeout(t) }
  /** Audio budget in 250 ms chunks: external mode sends at most 8 s in all. */
  let audioBudget = external ? 32 : Infinity

  function pcmChunk(i) {
    const n = 4000 // 250 ms at 16 kHz
    const buf = new ArrayBuffer(n * 2)
    const view = new DataView(buf)
    for (let k = 0; k < n; k++) {
      const ms = i * 250 + k / 16
      const t = ms / 1000
      const voiced = SPEECH.some(([a, b]) => ms >= a && ms < b)
      let s
      if (voiced) {
        const env = 0.55 + 0.45 * Math.sin(2 * Math.PI * 4 * t) // ~4 syllables a second
        s = 5000 * env * (0.6 * Math.sin(2 * Math.PI * 170 * t) + 0.3 * Math.sin(2 * Math.PI * 340 * t) + 0.1 * Math.sin(2 * Math.PI * 1020 * t))
      } else s = (Math.random() - 0.5) * 60 // room tone
      view.setInt16(k * 2, Math.max(-32768, Math.min(32767, Math.round(s))), true)
    }
    return buf
  }

  class FakeGlasses {
    constructor(deviceId) {
      this.deviceId = deviceId
      this.net = true
      this.sockets = new Set()
      this.live = null
      this.lensActions = []
      this.sentJson = []
      this.got = []
      this.audioTimer = null
      this.recycleTimer = null
      this.endedAt = 0
      this.frames = 0
    }
    openSocket = (url, headers, on) => {
      if (!this.net) {
        setTimeout(() => on.onClose(null, 'network down'), 0)
        return { send() {}, close() {} }
      }
      const ws = new WebSocket(url, { headers })
      ws.binaryType = 'arraybuffer'
      this.sockets.add(ws)
      let closed = false
      ws.on('open', () => on.onOpen())
      ws.on('message', (d, bin) => {
        if (bin) return on.onMessage(d)
        const text = d.toString()
        try {
          const m = JSON.parse(text)
          this.got.push(m)
          if (m.type !== 'prep_result' && m.type !== 'conflicts') say('speech → glasses', brief(m))
        } catch {
          // LiveSession logs it
        }
        on.onMessage(text)
      })
      ws.on('error', () => {})
      ws.on('close', (code, reason) => {
        this.sockets.delete(ws)
        if (closed) return
        closed = true
        say('glasses', `socket closed${code ? ` ${code}` : ''}`)
        on.onClose(code, reason.toString())
      })
      return {
        send: d => {
          if (ws.readyState !== 1) return
          if (typeof d === 'string') {
            const m = JSON.parse(d)
            this.sentJson.push(m)
            say('glasses → speech', brief(m))
          } else {
            this.frames += 1
            if (this.frames === 1 || this.frames % 8 === 0) say('glasses → speech', `audio frame #${this.frames} (250 ms, 16 kHz s16le)`)
          }
          ws.send(d)
        },
        close: () => ws.close(),
      }
    }
    boot() {
      this.startLive()
    }
    startLive() {
      if (this.live) this.live.dispose()
      this.endedAt = 0
      const live = new LiveSession({
        server: speechUrl,
        token,
        talkId: '',
        standby: true,
        deviceId: this.deviceId,
        agentVersion: AGENT_VERSION,
        battery: () => 78,
        openSocket: this.openSocket,
        clock,
        retryFirstMs: 500,
        retryMaxMs: 4000,
        log: l => verbose && say('  glasses log', l),
        onChange: () => {
          if (this.live !== live) return
          if (live.phase === 'ended') {
            this.stopAudio()
            if (!this.endedAt) this.endedAt = Date.now()
          }
        },
        onStart: () => {
          if (this.live === live) this.startAudio(live)
        },
        onLensAction: action => {
          if (this.live !== live) return
          this.lensActions.push({ action, session_id: live.sessionId, cue: live.view().cue ?? null })
          say('glasses', `lens ${action} (lens cue now: ${live.view().cue ? `"${live.view().cue}"` : 'none'})`)
        },
        onDone: () => {
          if (this.live === live) this.backToStandby()
        },
      })
      this.live = live
      live.start()
    }
    backToStandby() {
      this.stopAudio()
      const wait = Math.max(0, (this.endedAt || Date.now()) + 2500 - Date.now())
      say('glasses', `pitch over; "Ended" for ${wait} ms more, then a fresh standby`)
      this.recycleTimer = setTimeout(() => this.startLive(), wait)
    }
    startAudio(live) {
      this.stopAudio()
      let i = 0
      live.setMic(true)
      this.audioTimer = setInterval(() => {
        if (this.live !== live || live.ended) return this.stopAudio()
        if (audioBudget <= 0) return
        audioBudget -= 1
        live.pushAudio(pcmChunk(i++))
      }, 250)
    }
    stopAudio() {
      if (this.audioTimer) clearInterval(this.audioTimer)
      this.audioTimer = null
    }
    /** Wi-Fi gone: sockets die without a close handshake, and no new one opens. */
    vanish() {
      this.net = false
      for (const ws of this.sockets) ws.terminate()
    }
    restore() {
      this.net = true
    }
    /** Subtext closed on the glasses (in standby: no session_end). */
    off() {
      if (this.recycleTimer) clearTimeout(this.recycleTimer)
      this.stopAudio()
      this.live?.dispose()
      this.live = null
    }
    helloCount() {
      return this.sentJson.filter(m => m.type === 'device_hello').length
    }
  }

  // ---- 4. the phone --------------------------------------------------------------------------------
  const api = new PhoneApi({ service: `http://127.0.0.1:${svc.port}`, token: svc.ownerToken })
  const TALK = 'talk-demo'
  /** One REST call, logged; returns {status, body} instead of throwing. */
  const rest = async (label, fn) => {
    try {
      const body = await fn()
      say('phone → notes', `${label} → ${body === null ? 204 : 200}`)
      return { status: body === null ? 204 : 200, body }
    } catch (e) {
      if (!(e instanceof ApiError)) throw e
      say('phone → notes', `${label} → ${e.status}${e.body?.code ? ` code=${e.body.code}` : ''} "${e.message}"`)
      return { status: e.status, body: e.body }
    }
  }

  /** The glasses live screen: polls every 500 ms with the since cursor, as glasses-live.ts does. */
  class LiveScreen {
    constructor(settings) {
      this.mirror = new GlassesMirror(settings)
      this.track = NEW_TRACK
      this.screen = null
      this.last = null
      this.events = []
      this.stopped = false
      this.lastSummary = ''
      void this.loop()
    }
    async poll() {
      let p = await api.talkGlasses(TALK, this.mirror.since)
      if (!this.mirror.apply(p, Date.now())) {
        p = await api.talkGlasses(TALK, this.mirror.since)
        this.mirror.apply(p, Date.now())
      }
      const fresh = p.events.filter(e => !this.events.some(x => x.seq === e.seq && x.sid === p.session_id))
      for (const e of fresh) this.events.push({ ...e, sid: p.session_id })
      this.last = p
      const r = trackLive(this.track, p, TALK, Date.now())
      this.track = r.track
      this.screen = r.screen
      const types = [...new Set(fresh.map(e => e.msg.type))]
      const summary = `poll: run=${p.run?.state ?? '-'} glasses=${p.connected ? 'connected' : 'gone'} screen=${r.screen.kind}${r.screen.kind === 'live' ? `/${r.screen.glasses}` : ''} review_ready=${p.review_ready}`
      if (summary !== this.lastSummary || types.length) {
        say('phone ← notes', `${summary}${types.length ? ` +${fresh.length} events (${types.join(', ')})` : ''}${this.mirror.view().cue ? ` mirror cue "${this.mirror.view().cue}"` : ''}`)
        this.lastSummary = summary
      }
    }
    async loop() {
      while (!this.stopped) {
        try {
          this.mirror.tick(Date.now())
          await this.poll()
        } catch (e) {
          say('phone', `poll failed: ${e.message}`)
        }
        await sleep(500)
      }
    }
    of(type, sid) {
      return this.events.filter(e => e.msg.type === type && (!sid || e.sid === sid))
    }
    stop() {
      this.stopped = true
    }
  }
  const startTab = async () => {
    const v = await api.glasses()
    return { v, s: startState(v, TALK) }
  }

  // ---- 5. the scenario -----------------------------------------------------------------------------
  const glasses = new FakeGlasses(`rokid-sim${Date.now().toString(36)}`)
  cleanups.push(() => glasses.off())
  let screen = null
  cleanups.push(() => screen?.stop())
  let coach = presetSettings('coach')
  const startPitch = async label => {
    const r = await rest(`POST /talks/${TALK}/glasses/start`, () => api.startGlasses(TALK))
    check(`${label}: Start → 200 with a session_id`, r.status === 200 && r.body?.session_id, `status ${r.status}`)
    const sid = r.body?.session_id
    if (!sid) throw new Error(`${label}: no session_id`)
    screen?.stop()
    screen = new LiveScreen(coach)
    await waitFor(`${label} live`, () => screen.last?.run?.session_id === sid && screen.screen?.kind === 'live', 6000)
    check(`${label}: run live on the phone`, true, sid)
    return sid
  }
  const endPitch = async (label, sid, withinMs) => {
    const at = Date.now()
    const r = await rest(`POST /talks/${TALK}/glasses/end`, () => api.endGlasses(TALK))
    check(`${label}: End → 200`, r.status === 200 && r.body?.session_id === sid, `status ${r.status}`)
    await waitFor(`${label} review_ready`, () => screen.last?.review_ready && screen.last.session_id === sid, withinMs)
    const took = Date.now() - at
    check(`${label}: review_ready within ${withinMs / 1000} s of End`, true, `${took} ms`)
    check(`${label}: phone screen goes to the review`, screen.screen?.kind === 'review' && screen.screen.sessionId === sid, screen.screen?.kind)
    const rv = await rest(`GET /sessions/${sid}/review`, () => api.call('GET', `/sessions/${encodeURIComponent(sid)}/review`))
    check(`${label}: GET /sessions/:sid/review has the review`, rv.status === 200 && rv.body?.pending === false && rv.body.review?.type === 'session_review' && rv.body.review.session_id === sid, rv.body?.pending === true ? 'pending' : `status ${rv.status}`)
    check(`${label}: run ended`, screen.last?.run?.state === 'ended', screen.last?.run?.state)
    return took
  }
  const backInStandby = async (label, hellosBefore, ms = 12_000) => {
    await waitFor(`${label}: glasses in standby`, () => glasses.live?.stage === 'standby' && glasses.live.link === 'open' && glasses.helloCount() > hellosBefore, ms)
    check(`${label}: glasses back in standby (fresh socket, new device_hello)`, true, `${glasses.helloCount() - hellosBefore} new hello(s)`)
    const { v, s } = await waitFor(`${label}: Start tab ready`, async () => {
      const t = await startTab()
      return t.s.kind === 'ready' ? t : null
    }, 5000)
    check(`${label}: GET /glasses connected, Start tab ready`, v.connected && s.kind === 'ready', `run ${v.run?.state ?? '-'}`)
  }

  let failed = null
  try {
    // 5a. Glasses in standby, the phone sees them.
    glasses.boot()
    const ready = await waitFor('GET /glasses connected', async () => {
      const t = await startTab()
      return t.v.connected ? t : null
    }, 8000)
    say('phone → notes', `GET /glasses → connected=${ready.v.connected} link=${ready.v.link} start tab=${ready.s.kind}`)
    check('GET /glasses: glasses connected, Start tab ready', ready.v.link === 'connected' && ready.s.kind === 'ready')
    check('device: agent version, settings support, battery', ready.v.device?.agent_version === AGENT_VERSION && ready.v.device?.settings_support === true && ready.v.device?.battery === 78, JSON.stringify(ready.v.device))
    check('glasses lens in standby says Ready', glasses.live.view().status === 'Ready · start on your phone', glasses.live.view().status)

    // 5b. Settings: Coach me, wait 1000 ms.
    const want = presetSettings('coach')
    want.cues.wait_ms = 1000
    const put = await rest(`PUT /talks/${TALK}/settings (coach, wait 1000)`, () => api.putTalkSettings(TALK, want))
    if (put.body?.settings) coach = put.body.settings
    check('PUT settings saved', put.status === 200 && put.body.saved === true && put.body.settings.preset === 'coach' && put.body.settings.cues.wait_ms === 1000)
    const got = await rest(`GET /talks/${TALK}/settings`, () => api.talkSettings(TALK))
    check('GET settings returns them', got.body?.saved === true && got.body.settings.preset === 'coach')

    // 5c. Pitch 1: cues, lens actions, End, review.
    const sid1 = await startPitch('pitch 1')
    const ds = glasses.got.find(m => m.type === 'device_start' && m.session_id === sid1)
    check('glasses got device_start with the coach settings', ds?.settings?.preset === 'coach' && ds.settings.cues.wait_ms === 1000 && ds.talk_id === TALK)
    const ss = glasses.sentJson.find(m => m.type === 'session_start' && m.session_id === sid1)
    check('glasses answered with session_start (same id, settings)', ss?.settings?.preset === 'coach' && ss.talk_id === TALK)
    if (!external) check('speech-service ran the pitch with the coach settings', serviceLog.some(l => l.includes(`${sid1} settings coach: wait 1000 ms`)))

    // The steady next line (Dec 19; Coach me turns it on): the first point is up at Start, before a pause.
    if (!external) {
      const line1 = await waitFor('next_line on the glasses', () => glasses.got.find(m => m.type === 'next_line' && m.session_id === sid1 && m.text), 5000)
      check('steady next line reaches the glasses at Start', !!line1, `${line1.label} | ${line1.text}`)
      check('glasses lens keeps it up with no pause yet', glasses.live.view().under?.cue === line1.text, glasses.live.view().under?.cue ?? '-')
      await waitFor('phone mirror shows the line', () => screen.mirror.view().cue === line1.text, 6000)
      check('phone mirror shows the same line', true, screen.mirror.view().cue)
    }

    const cue = await waitFor('a mirrored cue_show (or pause_start)', () => screen.of('cue_show', sid1)[0] ?? (external ? screen.of('pause_start', sid1)[0] : null), 15_000)
    check('phone got a mirrored cue (via notes-service)', cue, brief(cue.msg))
    // The cue comes ahead of the pause; both lenses hold it until pause_start says the speaker stopped.
    await waitFor('a mirrored pause_start', () => screen.of('pause_start', sid1).length > 0, 5000)
    check('phone got a mirrored pause_start', true)
    if (cue.msg.type === 'cue_show') {
      const onLens = glasses.got.find(m => m.type === 'cue_show' && m.msg_id === cue.msg.msg_id)
      check('mirrored cue_show is the glasses’ own message (same msg_id)', onLens && onLens.text === cue.msg.text)
      await sleep(600)
      check('phone mirror lens shows the cue the glasses show', screen.mirror.view().cue && screen.mirror.view().cue === glasses.live.view().cue, `phone "${screen.mirror.view().cue}" / glasses "${glasses.live.view().cue}"`)
      if (!external) check('cue text is the expected one', cue.msg.text === 'First customer · 48 hours', cue.msg.text)
    }

    const hide = await rest(`POST /talks/${TALK}/glasses/lens {hide}`, () => api.lensAction(TALK, 'hide'))
    check('lens hide → 204', hide.status === 204)
    screen.mirror.hide(Date.now())
    await waitFor('glasses got lens hide', () => glasses.lensActions.some(a => a.action === 'hide' && a.session_id === sid1), 3000)
    check('glasses LiveSession got lens_action hide', true)
    const show = await rest(`POST /talks/${TALK}/glasses/lens {show}`, () => api.lensAction(TALK, 'show'))
    await waitFor('glasses got lens show', () => glasses.lensActions.some(a => a.action === 'show' && a.session_id === sid1), 3000)
    check('lens show → 204 and reaches the glasses', show.status === 204)
    const bad = await rest(`POST /talks/${TALK}/glasses/lens {wave}`, () => api.call('POST', `/talks/${TALK}/glasses/lens`, { action: 'wave' }))
    check('lens with a bad action → 400', bad.status === 400)

    await sleep(external ? 500 : 2500) // let "two days." and the next pause happen
    if (!external) {
      const ls = glasses.got.filter(m => m.type === 'next_line' && m.session_id === sid1)
      check('the line moved on as points were made', new Set(ls.map(m => m.line_id)).size >= 2, ls.map(m => m.text ?? '(cleared)').join(' → '))
    }
    const hellos1 = glasses.helloCount()
    await endPitch('pitch 1', sid1, 10_000)
    check('glasses got device_end and sent session_end', glasses.got.some(m => m.type === 'device_end' && m.session_id === sid1) && glasses.sentJson.some(m => m.type === 'session_end' && m.session_id === sid1))
    check('the review reached the glasses too', glasses.got.some(m => m.type === 'session_review' && m.session_id === sid1))
    const again = await rest(`POST /talks/${TALK}/glasses/end (after it ended)`, () => api.endGlasses(TALK))
    check('End after the pitch ended → 409 not_running', again.status === 409 && again.body?.code === 'not_running')

    // 5d. Back to standby; a second pitch; Start while it runs is busy.
    await backInStandby('after pitch 1', hellos1)
    const sid2 = await startPitch('pitch 2')
    check('pitch 2 has a new session_id', sid2 !== sid1)
    const busy = await rest(`POST /talks/${TALK}/glasses/start (while running)`, () => api.startGlasses(TALK))
    check('Start while a pitch runs → 409 busy', busy.status === 409 && busy.body?.code === 'busy', `${busy.status} ${busy.body?.code}`)
    await sleep(1500)
    const hellos2 = glasses.helloCount()
    await endPitch('pitch 2', sid2, 10_000)
    await backInStandby('after pitch 2', hellos2)

    // 5e. Subtext closed on the glasses: no_glasses.
    glasses.off()
    const gone = await waitFor('GET /glasses connected:false', async () => {
      const t = await startTab()
      return t.v.connected ? null : t
    }, 5000)
    check('glasses closed → GET /glasses connected:false, Start tab not_connected', !gone.v.connected && gone.s.kind === 'not_connected', gone.s.kind)
    const none = await rest(`POST /talks/${TALK}/glasses/start (no glasses)`, () => api.startGlasses(TALK))
    check('Start with no glasses → 409 no_glasses', none.status === 409 && none.body?.code === 'no_glasses', `${none.status} ${none.body?.code}`)

    // 5f. The glasses vanish mid-pitch (Wi-Fi gone, no session_end); End still brings the review.
    glasses.boot()
    await waitFor('glasses back', async () => (await startTab()).s.kind === 'ready', 8000)
    const sid3 = await startPitch('pitch 3')
    await sleep(2000)
    glasses.vanish()
    say('glasses', 'Wi-Fi gone (socket killed, reconnects fail)')
    await waitFor('phone sees the glasses gone', () => screen.screen?.kind === 'live' && screen.screen.glasses === 'reconnecting', 5000)
    check('phone: glasses reconnecting, the pitch keeps running', true)
    const took = await endPitch('pitch 3 (glasses gone)', sid3, 6500)
    check('review arrives within ~6 s with the glasses gone', took <= 6500, `${took} ms`)

    // 5g. The glasses' Wi-Fi comes back after their pitch was ended without them.
    const hellos3 = glasses.helloCount()
    glasses.restore()
    say('glasses', 'Wi-Fi back')
    await backInStandby('glasses back after their pitch ended without them', hellos3)
    const sid4 = await startPitch('pitch 4')
    await sleep(1000)
    await endPitch('pitch 4', sid4, 10_000)

    // 5h. Rejoin (Dec 18): two quick taps are Rokid's back, so Subtext closes mid-pitch; the wearer
    // opens it again. The page is new (new device id, knows no pitch) and gets the same pitch back.
    const hellos4 = glasses.helloCount()
    await backInStandby('after pitch 4', hellos4)
    const sid5 = await startPitch('pitch 5')
    await sleep(2000)
    const endsBefore = glasses.sentJson.filter(m => m.type === 'session_end').length
    glasses.off()
    say('glasses', 'Subtext closed mid-pitch (a double tap)')
    check('closing Subtext mid-pitch sends no session_end', glasses.sentJson.filter(m => m.type === 'session_end').length === endsBefore)
    await waitFor('phone sees the glasses gone', () => screen.screen?.kind === 'live' && screen.screen.glasses === 'reconnecting', 5000)
    check('phone: pitch 5 still live while Subtext is closed', screen.last?.run?.state === 'live' && screen.last.run.session_id === sid5, screen.last?.run?.state)
    await sleep(1500)
    glasses.deviceId = `rokid-sim-reopened${Date.now().toString(36)}`
    const gotBeforeReopen = glasses.got.length
    glasses.boot()
    say('glasses', 'Subtext opened again (a new page)')
    const resume = await waitFor('device_start with resume_at_ms', () => glasses.got.find(m => m.type === 'device_start' && m.session_id === sid5 && typeof m.resume_at_ms === 'number'), 5000)
    check('reopened glasses are handed pitch 5 back, where it is now', resume.resume_at_ms >= 3000 && resume.talk_id === TALK, `resume_at_ms ${Math.round(resume.resume_at_ms)}`)
    check('with the pitch’s settings', resume.settings?.preset === 'coach', resume.settings?.preset)
    const rejoin = await waitFor('session_start resumed app_restart', () => glasses.sentJson.find(m => m.type === 'session_start' && m.session_id === sid5 && m.resumed === 'app_restart'), 3000)
    check('glasses rejoin it (session_start, resumed app_restart)', !!rejoin)
    check('lens says Listening again', glasses.live.view().status === 'Listening', glasses.live.view().status)
    if (!external) {
      const again = await waitFor('the line again on the reopened page', () => glasses.got.slice(gotBeforeReopen).find(m => m.type === 'next_line' && m.session_id === sid5 && m.text), 3000)
      check('the reopened page gets the steady line back', glasses.live.view().under?.cue === again.text, again.text)
    }
    await waitFor('phone sees the glasses back in the pitch', () => screen.screen?.kind === 'live' && screen.screen.glasses === 'ok', 6000)
    check('phone: same pitch, glasses connected again', screen.last?.run?.session_id === sid5 && screen.last.run.state === 'live', screen.last?.run?.session_id)
    const hide5 = await rest(`POST /talks/${TALK}/glasses/lens hide (after the rejoin)`, () => api.lensAction(TALK, 'hide'))
    check('phone Hide reaches the reopened glasses', hide5.status === 204 && !!(await waitFor('lens_action on the new page', () => glasses.lensActions.find(a => a.session_id === sid5), 3000)))

    // 5i. A teammate's Telegram note reaches the Rokid lens (Dec 18): notes-service → speech-service →
    // glasses, shown at the next pause, and the glasses' report marks it shown for its sender.
    if (!external) {
      const MATE = { id: 501, first_name: 'Adhvik' }
      joinWithInvite(svc.store, createInvite(svc.store, { talk_id: TALK, recipient_presenter_id: 'p-abhi' }).token, { id: MATE.id, chat_id: MATE.id, first_name: MATE.first_name })
      const upd = tg.text(MATE, 'Mention the pilot')
      const noteId = `tg-${MATE.id}-${upd.message.message_id}`
      say('teammate → Telegram', '"Mention the pilot"')
      await waitFor('note stored', () => svc.store.getNote(noteId), 5000)
      const onGlasses = await waitFor('teammate_note on the glasses', () => glasses.got.find(m => m.type === 'teammate_note' && m.note_id === noteId && m.session_id === sid5), 5000)
      check('teammate note reaches the glasses through the cue server', onGlasses.text === 'Mention the pilot' && onGlasses.sender?.name === 'Adhvik', onGlasses.text)
      await waitFor('note on the lens at a pause', () => glasses.live.view().mate?.text === 'Mention the pilot', 12_000)
      check('glasses lens shows it on the teammate line at a pause', true, `${glasses.live.view().mate.sender} · ${glasses.live.view().mate.text}`)
      await waitFor('note marked shown', () => svc.store.getNote(noteId)?.state === 'shown', 5000)
      check('its sender’s record says shown', true, svc.store.getNote(noteId).state)
      await waitFor('phone mirror shows the note', () => screen.mirror.view().mate?.text === 'Mention the pilot', 6000)
      check('phone mirror lens shows the note too', true)
    }
    await endPitch('pitch 5 (rejoined)', sid5, 10_000)

    // 5j. Timer, over-time and Q&A (Dec 19). A short time limit (4 s, sent to speech-service the way
    // notes-service's prep path does) and a script with two questions from the room and a Q&A opener.
    if (!external) {
      const hellos5 = glasses.helloCount()
      await backInStandby('after pitch 5', hellos5)
      const LIMIT_S = 4
      const fixture = JSON.parse(readFileSync(join(root, 'speech-service/fixtures/demo-talk.json'), 'utf8'))
      const upsert = { ...fixture.messages.find(m => m.type === 'talk_upsert'), msg_id: `sim-limit-${Date.now()}`, time_limit_s: LIMIT_S }
      await new Promise((resolve, reject) => {
        const ws = new WebSocket(speechUrl, { headers: { Authorization: `Bearer ${token}` } })
        ws.on('open', () => {
          ws.send(JSON.stringify(upsert))
          say('sim → speech', `talk_upsert ${TALK} time_limit_s=${LIMIT_S}`)
          setTimeout(() => (ws.close(), resolve()), 500)
        })
        ws.on('error', reject)
      })
      // Audio ms since Start. The wearer's opening point, a question from the room the deck answers, one
      // it doesn't, then the wearer opens Q&A. Each is followed by a pause (wait 1000 ms).
      SPEECH = [
        [500, 3000],
        [5500, 7500],
        [11000, 13000],
        [16000, 17500],
      ]
      SCRIPT = [
        { start_ms: 500, end_ms: 3000, text: 'Speakers lose their place when a question changes the order of the talk.', speaker: 'wearer' },
        { start_ms: 5500, end_ms: 7500, text: 'How fast did you sign your first customer?', speaker: 'other' },
        { start_ms: 11000, end_ms: 13000, text: 'Do you have a patent on the hardware?', speaker: 'other' },
        { start_ms: 16000, end_ms: 17500, text: 'Happy to take questions.', speaker: 'wearer' },
      ]
      const qaWant = structuredClone(coach)
      qaWant.timing.warn_60 = false
      qaWant.timing.warn_30 = false
      qaWant.timing.warn_0 = false
      qaWant.timing.over_time = true
      qaWant.cues.answer_ai = true
      qaWant.cues.ask_team = true
      qaWant.lens.timer = 'left'
      qaWant.lens.status_line = 'problems'
      const put6 = await rest(`PUT /talks/${TALK}/settings (timer, over-time, ask team)`, () => api.putTalkSettings(TALK, qaWant))
      if (put6.body?.settings) coach = put6.body.settings
      check('pitch 6 settings saved (lens.timer left, over_time, ask_team, problems only)', put6.status === 200 && coach.lens.timer === 'left' && coach.timing.over_time === true && coach.cues.ask_team === true && coach.timing.warn_0 === false && coach.lens.status_line === 'problems')

      const sid6 = await startPitch('pitch 6')
      const gotFrom = () => glasses.got.filter(m => m.session_id === sid6)
      const clock0 = await waitFor('session_clock at Start', () => gotFrom().find(m => m.type === 'session_clock'), 5000)
      check('lens gets session_clock at Start (talk, the 4 s limit)', clock0.phase === 'talk' && clock0.time_limit_s === LIMIT_S && clock0.elapsed_ms < 1500, brief(clock0))
      const face0 = await waitFor('the corner timer', () => glasses.live.timer(), 3000)
      check('glasses corner timer counts down from the limit', /^0:0[0-4]$/.test(face0.text) || /^\+0:0\d$/.test(face0.text), face0.text)
      await waitFor('phone mirror has the clock', () => screen.mirror.clock(Date.now()), 6000)
      check('phone mirror has the pitch clock too', screen.mirror.clock(Date.now())?.limitS === LIMIT_S)

      // Over time: "Time's up · wrap up" on the TIME line, on the lens even with "Only problems".
      const over = await waitFor("over-time TIME cue", () => gotFrom().find(m => m.type === 'cue_show' && m.text === "Time's up · wrap up"), 12_000)
      check("past the limit the over-time cue reaches the glasses", over.label === 'TIME', `${over.label}: ${over.text}`)
      const look = lensLook(glasses.live.settings, false)
      await waitFor('over-time on the lens', () => shapeView(glasses.live.view(), look, true).status === "Time's up · wrap up", 8000)
      check('the lens status line shows it with status_line problems', true, shapeView(glasses.live.view(), look, true).status)
      const faceOver = await waitFor('timer past the limit', () => {
        const f = glasses.live.timer()
        return f && f.text.startsWith('+') ? f : null
      }, 3000)
      check('the corner timer goes "+m:ss", emphasised, past the limit', faceOver.over === true && /^\+0:\d\d$/.test(faceOver.text), faceOver.text)

      // A question from the room the deck answers: ANSWER at once, question_asked to the controller.
      const q1 = await waitFor('question_asked q-1 at notes-service', () => asked.find(m => m.session_id === sid6 && /first customer/i.test(m.text)), 12_000)
      check('question from the room reaches notes-service as question_asked', q1.speaker === 'other' && q1.answer_source === 'materials' && !!q1.answer && q1.forward === false, brief(q1))
      const ans1 = await waitFor('ANSWER cue for q-1', () => gotFrom().find(m => m.type === 'cue_show' && /^ANSWER/.test(m.label ?? '') && m.text !== 'Not in your materials. Your team has the question.'), 8000)
      check('the glasses get an ANSWER cue from the materials', !!ans1.text, `${ans1.label}: ${ans1.text}`)
      check('question_asked never goes to the glasses’ own socket', !glasses.got.some(m => m.type === 'question_asked'))
      await waitFor('phone mirror has q-1', () => screen.mirror.question()?.id === q1.question_id, 6000)
      const card1 = questionCard(screen.mirror.question(), coach, Date.now())
      check('phone question card shows the answer from the materials', card1.answer === q1.answer && card1.note === 'From your materials', `${card1.answer} · ${card1.note}`)

      // One the materials can't answer: forward=true, one Telegram message to the paired teammate.
      const sentBefore = tg.sent.length
      const q2 = await waitFor('question_asked for the patent question', () => asked.find(m => m.session_id === sid6 && /patent/i.test(m.text)), 12_000)
      check('unanswerable question: forward=true, no answer', q2.forward === true && q2.answer === null, brief(q2))
      const ans2 = await waitFor('Not in your materials cue', () => gotFrom().find(m => (m.type === 'cue_show' || m.type === 'cue_update') && m.text === 'Not in your materials. Your team has the question.'), 8000)
      check('lens ANSWER says "Not in your materials · asked your team"', /^ANSWER/.test(ans2.label ?? 'ANSWER'), ans2.text)
      await waitFor('phone mirror has q-2', () => screen.mirror.question()?.id === q2.question_id, 6000)
      const card2 = questionCard(screen.mirror.question(), coach, Date.now())
      check('phone question card says it went to the team', card2.answer === null && card2.note === 'Not in your materials · sent to your team', card2.note)
      const MATE = { id: 501, first_name: 'Adhvik' }
      const tgQ = await waitFor('question sent on Telegram', () => tg.sent.slice(sentBefore).find(x => x.chat_id === MATE.id && /patent/i.test(x.text)), 5000)
      check('notes-service asks the paired teammate on Telegram', /^Question for Abhi: /.test(tgQ.text), tgQ.text.split('\n')[0])
      await sleep(1500)
      const toMate = tg.sent.slice(sentBefore).filter(x => x.chat_id === MATE.id && /^Question for /.test(x.text))
      check('exactly one Telegram message, only the question (no deck facts, no answer)', toMate.length === 1 && !/48|\$30|13|customer/i.test(toMate[0].text), `${toMate.length} message(s)`)

      // Q&A: the wearer opens the floor; the steady line clears and the clock says qa.
      const qaClock = await waitFor('session_clock qa', () => gotFrom().find(m => m.type === 'session_clock' && m.phase === 'qa'), 12_000)
      check('Q&A: session_clock goes out with phase qa and its start', typeof qaClock.phase_started_ms === 'number' && qaClock.phase_started_ms >= 15_000, brief(qaClock))
      const cleared = gotFrom().filter(m => m.type === 'next_line').pop()
      check('Q&A: the steady next line is cleared', cleared?.text === null && !glasses.live.view().under, brief(cleared ?? { type: 'none' }))
      const qaFace = await waitFor('Q&A timer', () => (/^Q&A /.test(glasses.live.timer()?.text ?? '') ? glasses.live.timer() : null), 3000)
      check('glasses corner timer says Q&A', glasses.live.clockPhase === 'qa', qaFace.text)
      await waitFor('phone mirror in Q&A', () => screen.mirror.clock(Date.now())?.phase === 'qa', 6000)
      check('phone mirror clock is in Q&A too', true)

      // The teammate replies to the question in that chat: an ordinary note, on the lens.
      const upd = tg.text(MATE, 'We filed a provisional patent in March', { replyTo: tgQ.message_id })
      const noteId = `tg-${MATE.id}-${upd.message.message_id}`
      say('teammate → Telegram', 'reply "We filed a provisional patent in March"')
      const note = await waitFor('reply as teammate_note on the glasses', () => gotFrom().find(m => m.type === 'teammate_note' && m.note_id === noteId), 6000)
      check('the teammate’s reply reaches the glasses as a teammate note', note.text === 'We filed a provisional patent in March', note.text)
      await waitFor('reply on the lens', () => glasses.live.view().mate?.text === 'We filed a provisional patent in March', 12_000)
      check('the lens shows the reply on the teammate line', true, `${glasses.live.view().mate.sender} · ${glasses.live.view().mate.text}`)
      await sleep(1000)
      const afterQa = glasses.got.indexOf(qaClock)
      const talkAfterQa = glasses.got.slice(afterQa + 1).filter(m => m.session_id === sid6 && m.type === 'cue_show' && /^(TIME|NEXT|BACK|SKIPPED|FINISH|HANDOFF)/.test(m.label ?? ''))
      check('Q&A: no talk or over-time cues after it starts', talkAfterQa.length === 0, talkAfterQa.map(m => `${m.label}: ${m.text}`).join(' | ') || 'none')
      await endPitch('pitch 6 (Q&A)', sid6, 10_000)
    }
  } catch (e) {
    failed = e
    check('scenario ran to the end', false, e.message)
  }

  screen?.stop()
  await finish()

  console.log('\n=== Timeline (ms since start) ===')
  for (const l of timeline) console.log(l)
  console.log('\n=== Results ===')
  const w = Math.max(...results.map(r => r.name.length))
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name.padEnd(w)}  ${r.detail}`)
  const bad = results.filter(r => !r.ok).length
  console.log(`\n${results.length - bad}/${results.length} passed${failed ? ` (stopped: ${failed.message})` : ''}`)
  process.exit(bad ? 1 : 0)
}

function die(msg) {
  console.error(msg)
  process.exit(2)
}
