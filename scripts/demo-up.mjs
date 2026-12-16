#!/usr/bin/env node
// F0: everything for the demo, one command.   npm run demo:up [-- --no-sim] [-- --offline] [-- --fresh]
//   --offline: the offline Telegram even if notes-service/.env has a bot token
//   --fresh:   a new, empty database (just the default talk) for recording. The old one is kept;
//              without --fresh the next run goes back to it. Telegram links start over too.
//   --blank:   like --fresh, but with no talks at all: the app as someone opening it the first time.
//   speech-service (:8787)  the assistant: listening, pauses, cues, review (keys optional).
//                           Still started when notes-service/.env sets NOTES_PREP_URL to another
//                           server (e.g. Railway): the Even G2 simulator's session uses this one, while
//                           the phone's Start and the Rokid glasses use that one.
//   notes-service  (:8790)  talks, material, the phone's API, the Telegram bot
//                           (no TELEGRAM_BOT_TOKEN? an offline Telegram, and `npm run note -- "…"`)
//   Vite           (:5173)  the glasses app and the phone screens
//   Even's simulator        the glasses app, set up like a phone, on this Mac's microphone
// Anything already running is reused, not started twice. Ctrl+C stops what this started.
// Logs: .demo-logs/
import { spawn, execFileSync } from 'node:child_process'
import { createWriteStream, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const LOGS = join(ROOT, '.demo-logs')
const NO_SIM = process.argv.includes('--no-sim')
const FORCE_OFFLINE = process.argv.includes('--offline')
const BLANK = process.argv.includes('--blank')
const FRESH = BLANK || process.argv.includes('--fresh')
const stamp = new Date().toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-')
const OFFLINE_TOKEN = '123456789:offline-demo-token'
const dir = name => join(ROOT, name)
const sleep = ms => new Promise(r => setTimeout(r, ms))
const say = l => console.log(l)

if (Number(process.versions.node.split('.')[0]) < 22) {
  console.error(`Node 22 or newer is needed (this is ${process.version}).`)
  process.exit(1)
}
const missing = ['glasses-app', 'notes-service', 'speech-service'].filter(p => !existsSync(join(dir(p), 'node_modules')))
if (missing.length) {
  console.error(`First install the packages: npm run setup   (missing in ${missing.join(', ')})`)
  process.exit(1)
}
mkdirSync(LOGS, { recursive: true })

async function get(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(1500) })
    const text = await res.text()
    try {
      return { status: res.status, json: JSON.parse(text) }
    } catch {
      return { status: res.status, json: null }
    }
  } catch {
    return null
  }
}
async function waitFor(what, check, ms) {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    if (await check()) return
    await sleep(400)
  }
  throw new Error(`${what} didn't start within ${ms / 1000} s (see .demo-logs/)`)
}

const started = []
function start(name, cwd, cmd, args, env = {}) {
  const log = createWriteStream(join(LOGS, `${name}.log`), { flags: 'a' })
  const child = spawn(cmd, args, { cwd, env: { ...process.env, ...env }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
  child.stdout.pipe(log)
  child.stderr.pipe(log)
  started.push({ name, child })
  return child
}
function stopAll() {
  for (const { child } of started.splice(0))
    try {
      process.kill(-child.pid, 'SIGTERM')
    } catch {
      /* already gone */
    }
}
process.on('SIGINT', () => (say('\nStopping what this started…'), stopAll(), process.exit(0)))
process.on('SIGTERM', () => (stopAll(), process.exit(0)))

/** A setting from notes-service/.env (the environment wins, as in notes-service). Never printed. */
function envValue(text, key) {
  if (process.env[key] !== undefined) return process.env[key].trim()
  const m = new RegExp(`^\\s*${key}\\s*=\\s*(.*)$`, 'm').exec(text)
  if (!m) return ''
  const v = m[1].trim()
  return /^(["']).*\1$/.test(v) ? v.slice(1, -1) : v.replace(/\s+#.*$/, '')
}
/** The host of NOTES_PREP_URL when it points at another machine (Railway), else null. */
function remoteSpeechHost(url) {
  if (!url || url === 'off') return null
  try {
    const host = new URL(url).hostname
    return ['localhost', '127.0.0.1', '[::1]', '::1', '0.0.0.0'].includes(host) ? null : new URL(url).host
  } catch {
    return null
  }
}

const status = {}
try {
  const envText = existsSync(join(dir('notes-service'), '.env')) ? readFileSync(join(dir('notes-service'), '.env'), 'utf8') : ''
  const remote = remoteSpeechHost(envValue(envText, 'NOTES_PREP_URL'))
  // A fresh database needs fresh services: the speech service would still remember the old talk.
  if (FRESH && ((await get('http://localhost:8787/health')) || (await get('http://localhost:8790/health'))))
    throw new Error('--fresh needs the speech service and notes-service stopped first (Ctrl+C where demo:up runs)')
  // 1. The speech service. The Even G2 simulator's live session always uses this local one (its
  //    gateway default), so it starts even when notes-service talks to one elsewhere (Rokid Start).
  if (remote) say(`Rokid cues come from ${remote} (NOTES_PREP_URL in notes-service/.env); the local speech-service still serves the simulator.`)
  if ((await get('http://localhost:8787/health'))?.json?.ok) status.speech = 'already running'
  else {
    start('speech-service', dir('speech-service'), 'npm', ['start'])
    await waitFor('speech-service', async () => (await get('http://localhost:8787/health'))?.json?.ok, 30_000)
    status.speech = 'started'
  }
  const speech = (await get('http://localhost:8787/health')).json

  // 2. notes-service: the real bot if notes-service/.env has a token, else the offline Telegram.
  const realBot = !FORCE_OFFLINE && (/^\s*TELEGRAM_BOT_TOKEN\s*=\s*\S+/m.test(envText) || !!process.env.TELEGRAM_BOT_TOKEN)
  const notesEnv = realBot ? {} : { TELEGRAM_BOT_TOKEN: OFFLINE_TOKEN, TELEGRAM_API_ROOT: 'http://127.0.0.1:8795', NOTES_DB: 'data/offline.db' }
  if (FRESH) notesEnv.NOTES_DB = `data/demo-${stamp}.db`
  if (BLANK) notesEnv.NOTES_SEED_DEMO = '0'
  let notes = await get('http://localhost:8790/health')
  if (notes?.json?.bot) status.notes = 'already running'
  else {
    if (!realBot) {
      if (!(await get('http://127.0.0.1:8795/'))) start('offline-telegram', dir('notes-service'), 'npm', ['run', '-s', 'offline-telegram'], { NOTES_DB: notesEnv.NOTES_DB })
      await waitFor('the offline Telegram', async () => !!(await get('http://127.0.0.1:8795/')), 20_000)
    }
    start('notes-service', dir('notes-service'), 'npm', ['run', '-s', 'dev'], notesEnv)
    await waitFor('notes-service', async () => !!(await get('http://localhost:8790/health'))?.json?.bot, 40_000)
    status.notes = 'started'
  }
  notes = await get('http://localhost:8790/health')
  // The offline Telegram's bot is the fake one the tests use.
  const offline = notes.json.bot === '@speaking_cues_test_bot'

  // 3. Vite.
  if (await get('http://localhost:5173/')) status.vite = 'already running'
  else {
    start('vite', dir('glasses-app'), 'npm', ['run', '-s', 'dev', '--', '--port', '5173', '--strictPort'])
    await waitFor('Vite', async () => !!(await get('http://localhost:5173/')), 30_000)
    status.vite = 'started'
  }

  // 4. The setup link (the same one `npm run phone-setup -- --local` prints), and the simulator with it.
  const setup = execFileSync('npm', ['run', '-s', 'phone-setup', '--', '--local', '--no-qr'], { cwd: dir('notes-service'), env: { ...process.env, ...notesEnv }, encoding: 'utf8' })
  const link = /http:\/\/localhost:5173\/\S+/.exec(setup)?.[0]
  if (!link) throw new Error(`couldn't get the phone setup link:\n${setup}`)
  if (!NO_SIM) {
    const simUrl = link.replace('/?', '/?autostart=0&')
    start('simulator', dir('glasses-app'), 'npx', ['evenhub-simulator', simUrl])
    status.sim = 'started (mic: this Mac)'
  }

  const keys = speech.ai === 'off' && speech.stt === 'none' ? '  ← no keys: pauses and section cues only (speech-service/.env.example)' : speech.stt === 'none' ? '  ← no DEEPGRAM_API_KEY: no transcript' : speech.ai === 'off' ? '  ← no AI key: exact words only' : ''
  say('')
  say('Speaking cues · running')
  say(`  speech-service   http://localhost:8787   ai: ${speech.ai} · stt: ${speech.stt}   (${status.speech})${keys}`)
  if (remote) say(`  Rokid / Start    ${remote}   (from NOTES_PREP_URL; the phone's Start and the glasses use this one)`)
  say(`  notes-service    http://localhost:8790   ${offline ? `Telegram: OFFLINE (${FORCE_OFFLINE ? '--offline' : 'no TELEGRAM_BOT_TOKEN'}). Send a teammate note: npm run note -- "Mention the clinic pilot"` : `Telegram: ${notes.json.bot}`}   (${status.notes})`)
  say(`  Vite             http://localhost:5173   (${status.vite})`)
  if (FRESH) say(`  database         notes-service/${notesEnv.NOTES_DB}   (${BLANK ? 'blank: no talks yet' : 'fresh: one empty talk'}; run without --${BLANK ? 'blank' : 'fresh'} to go back)`)
  say(`  simulator        ${NO_SIM ? 'not started (--no-sim)' : status.sim}`)
  say('')
  say('Phone screens on this laptop (open in a browser; the page removes the token from the address bar):')
  say(`  ${link}`)
  say('A phone on the same Wi-Fi: cd notes-service && npm run phone-setup   (prints a QR)')
  say(`Logs: .demo-logs/ · Ctrl+C stops what this started${started.length ? ` (${started.map(s => s.name).join(', ')})` : ' (nothing: everything was already running)'}.`)
  if (!started.length) process.exit(0)
} catch (err) {
  console.error(`demo:up: ${err instanceof Error ? err.message : String(err)}`)
  stopAll()
  process.exit(1)
}
