// T0: boot order matters.
//   lock → database → getMe (token OK?) → this database belongs to this bot?
//   → deleteWebhook (keeping queued notes) → commands/profile → poll → /health
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { dirname } from 'node:path'
import { GrammyError, type Bot } from 'grammy'
import { phoneApi } from './api.ts'
import { createBot, type BotHooks } from './bot.ts'
import { cardButtons, cardText, CardUpdater } from './cards.ts'
import { botIdOf, redactor, type Config } from './config.ts'
import { COMMANDS, DESCRIPTION, GROUP_COMMANDS, SHORT_DESCRIPTION } from './copy.ts'
import { takeLock } from './lock.ts'
import { Poller, type PollState } from './poller.ts'
import { NotesRelay, RELAY_PATH } from './relay.ts'
import { Store, type Note } from './store.ts'
import { PrepLink, type AssistantState } from './prep.ts'
import { GlassesRelay } from './glasses.ts'
import { SpeakerBot } from './speaker-bot.ts'
import { QuestionForwarder } from './questions.ts'

export interface Service {
  bot: Bot
  store: Store
  poller: Poller
  relay: NotesRelay
  cards: CardUpdater
  /** Section 3: the link to Adhvik's prep endpoint. */
  prep: PrepLink
  /** Section 4: the speaker's conflict cards in Telegram. */
  speaker: SpeakerBot
  /** Phone app plan §6: Start/End/lens for the Rokid glasses, through the prep link. */
  glasses: GlassesRelay
  /** Live: questions the materials can't answer, asked of the team on Telegram. */
  questions: QuestionForwarder
  /** Expire notes that waited too long (T8); runs on a timer, callable from tests. */
  expireStale(now?: number): number
  /** The speaker's phone presents this on the HTTP API (never logged). */
  ownerToken: string
  port: number
  health(): Health
  stop(): Promise<void>
}

export interface Health {
  ok: boolean
  bot: string
  polling: PollState
  last_update_at: string | null
  updates_handled: number
  /** Glasses apps on the notes relay (T4). */
  apps: number
  /** "offline" while polling or card edits fail for network reasons (T8). */
  telegram: 'ok' | 'offline'
  card_edits_queued: number
  /** Section 3: Adhvik's prep endpoint ('off' when none is configured). */
  assistant: AssistantState
  /** true: the stand-in (fake gateway); false: a real assistant; null: not known yet. */
  assistant_simulated: boolean | null
  /** Phone app plan §6: Rokid glasses on speech-service (no device details here). */
  glasses: { connected: boolean }
  error: string | null
}

/**
 * When things happened to a note, for latency measurement (T12). IDs and
 * times only, never note text.
 */
export type TimingEvent =
  | { kind: 'received'; note_id: string; telegram_ms: number; at: number }
  | { kind: 'card_sent'; note_id: string; at: number }
  | { kind: 'card_edited'; note_id: string; state: Note['state']; at: number }

export async function startService(
  config: Config,
  opts: { log?: (line: string) => void; onFatal?: (state: PollState, message: string) => void; timing?: (e: TimingEvent) => void } = {},
): Promise<Service> {
  const redact = redactor(config.token)
  const log = (line: string) => (opts.log ?? console.log)(redact(line))
  mkdirSync(dirname(config.dbPath), { recursive: true }) // first run: data/ doesn't exist yet
  const release = takeLock(`${config.dbPath}.lock`)
  let store: Store | undefined
  let server: Server | undefined
  let relayForCleanup: NotesRelay | undefined
  let cardsForCleanup: CardUpdater | undefined
  let sweepForCleanup: ReturnType<typeof setInterval> | undefined
  let prepForCleanup: PrepLink | undefined
  let speakerForCleanup: SpeakerBot | undefined
  let glassesForCleanup: GlassesRelay | undefined
  try {
    store = new Store(config.dbPath)
    const db = store
    let relay: NotesRelay | null = null
    let cards: CardUpdater | null = null
    const expireMinutes = config.expireMinutes ?? 5
    const hooks: BotHooks = {
      onNote: (note, telegramMs) => {
        if (telegramMs !== undefined) opts.timing?.({ kind: 'received', note_id: note.note_id, telegram_ms: telegramMs, at: note.created_at })
        relay?.noteChanged(note)
      },
      onChange: note => {
        relay?.noteChanged(note)
        cards?.update(note.note_id)
      },
      card: note => ({ text: cardText(note, cards!.facts(note)), buttons: cardButtons(note) }),
      onHandoff: (sessionId, who) => relay?.handoff(sessionId, who) ?? false,
      cardSent: (note, text) => {
        opts.timing?.({ kind: 'card_sent', note_id: note.note_id, at: Date.now() })
        cards?.sentNow(note, text)
        cards?.update(note.note_id) // anything that happened while it was being sent
      },
    }
    // Section 4: the speaker's conflict cards share the correction record with the phone.
    const prepLink = new PrepLink(config.prepUrl ?? null, db, log, undefined, config.prepToken)
    prepForCleanup = prepLink
    const glasses = new GlassesRelay({ store: db, link: prepLink, log, startTimeoutMs: config.glassesStartMs, endTimeoutMs: config.glassesEndMs, idleGraceMs: config.glassesIdleGraceMs })
    glassesForCleanup = glasses
    prepLink.onDeviceStatus = m => glasses.deviceStatus(m)
    prepLink.onDisconnect = () => glasses.linkDown()
    let botRef: Bot | null = null
    // Live (Dec 19): a question the materials can't answer goes to the talk's teammates on Telegram.
    const questions = new QuestionForwarder({
      store: db,
      api: { sendMessage: (...a) => botRef!.api.sendMessage(...a) },
      log,
      askTeam: talkId => glasses.settingsFor(talkId).settings.cues.ask_team,
    })
    prepLink.onSessionMessage = m => {
      glasses.mirror(m) // the phone's lens mirror (session_clock and question_asked included)
      if (m.type === 'question_asked') void questions.handle(m).catch(err => log(`[question] failed: ${err instanceof Error ? err.message : String(err)}`))
    }
    const speaker = new SpeakerBot({
      store: db,
      api: { sendMessage: (...a) => botRef!.api.sendMessage(...a), editMessageText: (...a) => botRef!.api.editMessageText(...a) },
      prep: prepLink,
      log,
      everyMs: config.cardEveryMs,
    })
    speakerForCleanup = speaker
    prepLink.onChange = talkId => void speaker.sync(talkId)
    const bot = createBot(config.token, config.apiRoot, store, log, hooks, speaker.composer())
    botRef = bot
    cards = new CardUpdater(bot.api, store, {
      log,
      expireMinutes,
      everyMs: config.cardEveryMs,
      onEdited: (n, at) => opts.timing?.({ kind: 'card_edited', note_id: n.note_id, state: n.state, at }),
    })
    const cardUpdater = cards
    cardsForCleanup = cards
    try {
      await bot.init()
    } catch (err) {
      if (err instanceof GrammyError && err.error_code === 401) throw new Error('Telegram rejected the bot token (401). Check TELEGRAM_BOT_TOKEN.')
      throw new Error(redact(`could not reach Telegram: ${err instanceof Error ? err.message : String(err)}`))
    }
    const owner = store.getKv('bot_id')
    const botId = String(botIdOf(config.token))
    if (owner && owner !== botId) {
      throw new Error(`${config.dbPath} belongs to another bot (id ${owner}). Use one database per bot (NOTES_DB), since the poll offset is per bot.`)
    }
    store.setKv('bot_id', botId)
    store.setKv('bot_username', bot.botInfo.username ?? '')

    // Polling and a webhook can't both be on. Never drop pending updates: they are teammates' notes.
    await bot.api.deleteWebhook({ drop_pending_updates: false })
    await syncProfile(bot, store, log)

    // T9: the glasses app presents a per-talk token (POST /talks/:id/app-token).
    // NOTES_APP_TOKEN is an operator override for tests and the dev harness only.
    const operator = config.appToken ? Buffer.from(config.appToken) : null
    const authorize = (token: string, talkId: string) => {
      const given = Buffer.from(token)
      if (operator && given.length === operator.length && timingSafeEqual(given, operator)) return true
      return db.appTokenValid(token, talkId)
    }
    let ownerToken = config.ownerToken ?? store.getKv('owner_token')
    if (!ownerToken) {
      ownerToken = randomBytes(24).toString('base64url')
      store.setKv('owner_token', ownerToken)
    }
    store.deleteKv('app_token') // the old all-talks token (before T9) no longer opens anything
    if (config.seedDemo !== false) seedDemoTalk(store, log)
    relay = new NotesRelay({
      store: db,
      authorize,
      log,
      resendMs: config.resendMs,
      onStateChange: note => cardUpdater.update(note.note_id),
      // Rokid: a pitch started from the phone has no app on this relay; its notes ride the cue server link.
      glasses: { runs: sid => glasses.runsSession(sid), running: () => glasses.runningSessions(), send: (msg, resend) => glasses.sendNote(msg, resend) },
    })
    const notesRelay = relay
    glasses.onNoteState = (sid, noteId, state, revision) => notesRelay.glassesReport(sid, noteId, state, revision)
    relayForCleanup = relay

    // T8: a note not shown within the window has missed its moment. It is never
    // resent; if the app already holds it, the relay withdraws it (reason: expired).
    const expireStale = (now = Date.now()) => {
      let n = 0
      for (const note of db.expirable(now - expireMinutes * 60_000)) {
        const after = db.setNoteState(note.note_id, 'expired', 'service')
        if (!after) continue
        n++
        log(`[note] ${note.note_id} expired after ${expireMinutes} min unshown`)
        notesRelay.noteChanged(after)
        cardUpdater.update(after.note_id)
      }
      return n
    }
    const sweep = setInterval(() => expireStale(), config.sweepMs ?? 5000)
    sweepForCleanup = sweep
    // After a restart: cards may have missed changes while we were down.
    for (const note of db.liveNotesWithCards()) cardUpdater.update(note.note_id)

    const poller = new Poller(bot, store, { timeoutS: config.pollTimeoutS, log, onFatal: opts.onFatal })
    void poller.start()
    log(`[service] @${bot.botInfo.username} polling (database ${config.dbPath}, offset ${poller.offset ?? 'none yet'})`)

    const health = (): Health => ({
      ok: poller.state === 'running' || poller.state === 'starting',
      bot: `@${bot.botInfo.username}`,
      polling: poller.state,
      last_update_at: poller.lastUpdateAt === null ? null : new Date(poller.lastUpdateAt).toISOString(),
      updates_handled: poller.handled,
      apps: notesRelay.connected,
      telegram: poller.state === 'retrying' || cardUpdater.offline ? 'offline' : 'ok',
      card_edits_queued: cardUpdater.queued,
      assistant: prepLink.state,
      assistant_simulated: prepLink.state === 'connected' ? prepLink.simulated : null,
      glasses: { connected: glasses.connected },
      error: poller.lastError,
    })
    prepLink.start()
    const handleApi = phoneApi({
      prep: prepLink,
      glasses,
      speaker,
      notion: config.notion ?? null,
      speechHttp: config.prepUrl ? config.prepUrl.replace(/^ws(s?):/, 'http$1:').replace(/\/prep$/, '') : null,
      speechToken: config.prepToken,
      store: db,
      api: bot.api,
      ownerToken,
      botUsername: () => bot.botInfo.username ?? '',
      corsOrigins: config.corsOrigins ?? DEFAULT_CORS,
      log,
    })
    server = createServer((req, res) => {
      void handleApi(req, res).then(handled => {
        if (!handled) plain(req, res)
      })
    })
    const plain = (req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => {
      if (req.method === 'GET' && req.url?.split('?')[0] === '/health') {
        // Open and secret-free, so the phone screen may read it too (section 3 P0).
        const origin = req.headers.origin
        if (origin && (config.corsOrigins ?? DEFAULT_CORS).includes(origin)) res.setHeader('access-control-allow-origin', origin)
        const h = health()
        res.writeHead(h.ok ? 200 : 503, { 'content-type': 'application/json' }).end(JSON.stringify(h))
      } else if (req.method === 'GET' && req.url?.split('?')[0] === '/') {
        res.writeHead(200, { 'content-type': 'text/plain' }).end('notes-service: see /health')
      } else res.writeHead(404).end()
    }
    await new Promise<void>((resolve, reject) => {
      server!.once('error', reject)
      server!.listen(config.port, config.host ?? '127.0.0.1', () => resolve())
    })
    notesRelay.attach(server)
    const port = (server.address() as { port: number }).port
    log(`[service] health on http://127.0.0.1:${port}/health · notes relay on ws://127.0.0.1:${port}${RELAY_PATH}`)

    const s = store
    const srv = server
    return {
      bot,
      store: s,
      poller,
      relay: notesRelay,
      cards: cardUpdater,
      prep: prepLink,
      speaker,
      glasses,
      questions,
      expireStale,
      ownerToken,
      port,
      health,
      async stop() {
        clearInterval(sweep)
        questions.stop()
        cardUpdater.stop()
        speaker.stop()
        glasses.stop()
        prepLink.stop()
        await poller.stop()
        await notesRelay.close()
        await new Promise<void>(resolve => srv.close(() => resolve()))
        s.close()
        release()
      },
    }
  } catch (err) {
    clearInterval(sweepForCleanup)
    cardsForCleanup?.stop()
    speakerForCleanup?.stop()
    glassesForCleanup?.stop()
    prepForCleanup?.stop()
    await relayForCleanup?.close()
    server?.close()
    store?.close()
    release()
    throw err
  }
}

const DEFAULT_CORS = ['http://localhost:5173', 'http://127.0.0.1:5173']

/** Commands and profile text live in the repo; they're only re-sent when they change. */
async function syncProfile(bot: Bot, store: Store, log: (line: string) => void) {
  const want = createHash('sha256').update(JSON.stringify({ COMMANDS, GROUP_COMMANDS, DESCRIPTION, SHORT_DESCRIPTION })).digest('hex').slice(0, 16)
  if (store.getKv('profile_hash') === want) return
  await bot.api.setMyCommands([...COMMANDS], { scope: { type: 'all_private_chats' } })
  await bot.api.setMyCommands([...GROUP_COMMANDS], { scope: { type: 'all_group_chats' } })
  await bot.api.setMyDescription(DESCRIPTION)
  await bot.api.setMyShortDescription(SHORT_DESCRIPTION)
  store.setKv('profile_hash', want)
  log('[service] commands and profile text updated')
}

/** Until section 3 creates talks: the glasses app's default talk, Abhi wearing, Adhvik presenting. */
export const DEMO_TALK = {
  talk_id: 'talk-demo',
  title: 'Speaking cues · pitch',
  presenters: [
    { presenter_id: 'p-abhi', name: 'Abhi', wears_glasses: true },
    { presenter_id: 'p-adhvik', name: 'Adhvik', wears_glasses: false },
  ],
  wearer: 'p-abhi',
}

function seedDemoTalk(store: Store, log: (line: string) => void) {
  if (store.getTalk(DEMO_TALK.talk_id)) return
  store.tx(() => {
    store.upsertTalk(DEMO_TALK.talk_id, DEMO_TALK.title)
    for (const p of DEMO_TALK.presenters) store.upsertPresenter({ ...p, talk_id: DEMO_TALK.talk_id })
    store.setTalkPlan(DEMO_TALK.talk_id, { time_limit_s: null, wearer_presenter_id: DEMO_TALK.wearer })
  })
  log(`[service] seeded the demo talk "${DEMO_TALK.title}" (${DEMO_TALK.talk_id})`)
}
