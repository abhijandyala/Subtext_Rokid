// Builds the live copy of the agent (Step 4), outside the repo, with lib/config.ts filled in.
//
//   npm run live -- --server wss://<speech-service domain> --talk <talk_id> [--prep <outline.json>]
//                   [--out ~/subtext-rokid-live] [--replay <file.wav>]
//   npm run live -- --server wss://<speech-service domain> --selftest [--out ~/subtext-rokid-selftest]
//   npm run live -- --server wss://<speech-service domain> --keylog [--out ~/subtext-rokid-keylog]
//
// - The token is read from SUBTEXT_TOKEN_FILE (default ~/.subtext-token) and written only into
//   <out>/lib/config.ts. It's never printed, and <out> must be outside this repo so it can't be
//   committed. The repo's own lib/config.ts stays empty (demo mode; lib/config.test.ts).
// - --prep posts a talk outline (the speech-service fixture format: { messages: [...] }) to the
//   server first, so the talk exists there. The phone app does this in real use.
// - --replay (simulator tests only): converts a recording to raw 16 kHz mono PCM, serves it on
//   127.0.0.1 and points lib/config.ts replayUrl at it, so the page streams it instead of the mic.
//   The server keeps running until Ctrl+C.
// - --selftest (Step 6): the copy opens on pages/selftest instead of the cue page. It needs no
//   talk; its socket never starts a session, so nothing is transcribed (lib/selftest.ts).
// - --keylog: the cue page stays in demo mode (sample frames, no pitch, no cost) and sends every
//   temple key and what it did to the server log (lib/keylog.ts), to check the controls on the glasses.
// Then: `npx --yes @yodaos-pkg/aix-cli@0.13.0 preview <out> --dev` for the browser simulator,
// AIUI Studio → New Agent → Import from local folder → <out>, or `aix pack <out>` for the glasses.
import { execFileSync } from 'node:child_process'
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROKID = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const REPO = resolve(ROKID, '..')
const args = process.argv.slice(2)
const opt = name => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : undefined)
const home = p => (p ? p.replace(/^~(?=\/|$)/, homedir()) : p)

const server = (opt('server') ?? '').replace(/\/+$/, '')
const talkId = opt('talk') ?? ''
const prep = home(opt('prep'))
const replay = home(opt('replay'))
const selftest = args.includes('--selftest')
const keyLog = args.includes('--keylog')
const out = resolve(home(opt('out') ?? (selftest ? '~/subtext-rokid-selftest' : keyLog ? '~/subtext-rokid-keylog' : '~/subtext-rokid-live')))
if (!/^wss?:\/\/[^/]+$/.test(server) || (!talkId && !selftest && !keyLog)) {
  console.error('usage: npm run live -- --server wss://<domain> (--talk <talk_id> | --selftest | --keylog) [--prep outline.json] [--out dir] [--replay file.wav]')
  process.exit(2)
}
if (!relative(REPO, out).startsWith('..')) {
  console.error(`--out must be outside the repo (${REPO}), so the token can never be committed.`)
  process.exit(2)
}
const tokenFile = home(process.env.SUBTEXT_TOKEN_FILE ?? '~/.subtext-token')
const token = existsSync(tokenFile) ? readFileSync(tokenFile, 'utf8').trim() : ''
if (!token) {
  console.error(`No token in ${tokenFile}. Set SUBTEXT_TOKEN_FILE.`)
  process.exit(2)
}
const hide = s => String(s).split(token).join('***')

// 1. The talk on the server.
if (prep) {
  const body = JSON.parse(readFileSync(prep, 'utf8'))
  const messages = body.messages ?? body
  const http = server.replace(/^ws/, 'http')
  const t0 = Date.now()
  const res = await fetch(`${http}/v0/messages?wait=model`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(messages),
  })
  const reply = await res.json().catch(() => [])
  const result = Array.isArray(reply) ? reply.find(m => m.type === 'prep_result') : null
  const points = result?.sections?.reduce((n, s) => n + s.points.length, 0) ?? 0
  console.log(`prep: ${res.status}, ${result?.sections?.length ?? 0} sections, ${points} points, ${Date.now() - t0} ms`)
  if (!res.ok || !result) {
    console.error(hide(`prep failed: ${JSON.stringify(reply).slice(0, 300)}`))
    process.exit(1)
  }
  if (messages[0]?.talk_id && messages[0].talk_id !== talkId) console.warn(`note: the outline is for ${messages[0].talk_id}, not --talk ${talkId}`)
}

// 2. The replay server (simulator only).
let replayUrl = ''
if (replay) {
  const dir = mkdtempSync(join(tmpdir(), 'subtext-replay-'))
  const pcmPath = join(dir, 'talk.pcm')
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-i', replay, '-ac', '1', '-ar', '16000', '-f', 's16le', pcmPath])
  const pcm = readFileSync(pcmPath)
  const srv = createServer((req, res) => {
    res.setHeader('access-control-allow-origin', '*')
    if (req.url !== '/talk.pcm') return res.writeHead(404).end()
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': pcm.length }).end(pcm)
  })
  await new Promise(r => srv.listen(0, '127.0.0.1', r))
  replayUrl = `http://127.0.0.1:${srv.address().port}/talk.pcm`
  console.log(`replay: ${replay} → ${(pcm.length / 32000).toFixed(1)} s of 16 kHz PCM at ${replayUrl}`)
}

// 3. The live copy.
rmSync(out, { recursive: true, force: true })
mkdirSync(out, { recursive: true, mode: 0o700 })
for (const f of ['app.js', 'app.json', 'AGENTS.md', 'package.json', '.aixignore', 'lib', 'pages', '.aix']) {
  if (existsSync(join(ROKID, f))) cpSync(join(ROKID, f), join(out, f), { recursive: true, filter: src => !src.endsWith('.test.ts') && !src.endsWith('.DS_Store') })
}
// The commit the copy comes from, + when the working tree has changes: the key log shows it.
let build = ''
try {
  const sha = execFileSync('git', ['-C', REPO, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim()
  const dirty = execFileSync('git', ['-C', REPO, 'status', '--porcelain', '--', 'glasses-rokid'], { encoding: 'utf8' }).trim() !== ''
  build = `${sha}${dirty ? '+' : ''}`
} catch {
  build = 'unknown'
}
const config = `// Written by glasses-rokid/tools/make-live.mjs. Holds the token: never commit or share this folder.
export const LIVE = {
  server: ${JSON.stringify(server)},
  token: ${JSON.stringify(token)},
  talkId: ${JSON.stringify(talkId)},
  replayUrl: ${JSON.stringify(replayUrl)},
  keyLog: ${keyLog},
  build: ${JSON.stringify(build)},
}
`
writeFileSync(join(out, 'lib', 'config.ts'), config, { mode: 0o600 })
if (selftest) {
  // The agent opens on its first page: make it the self-test.
  const app = JSON.parse(readFileSync(join(out, 'app.json'), 'utf8'))
  app.pages = ['pages/selftest/index', ...app.pages.filter(p => p !== 'pages/selftest/index')]
  writeFileSync(join(out, 'app.json'), JSON.stringify(app, null, 2) + '\n')
} else {
  // The live and key-log copies don't need the self-test, and the glasses seem to refuse a package
  // over about 95 KiB unpacked (Dec 16: 97,213 bytes installed, 97,579 and up did not, "Subtext is
  // not installed"; docs/rokid/step6-selftest.md). Leaving it out saves about 19 KB.
  const app = JSON.parse(readFileSync(join(out, 'app.json'), 'utf8'))
  app.pages = app.pages.filter(p => p !== 'pages/selftest/index')
  writeFileSync(join(out, 'app.json'), JSON.stringify(app, null, 2) + '\n')
  rmSync(join(out, 'pages', 'selftest'), { recursive: true, force: true })
  rmSync(join(out, 'lib', 'selftest.ts'), { force: true })
}
chmodSync(join(out, 'lib', 'config.ts'), 0o600)
console.log(`${selftest ? 'self-test' : keyLog ? 'key-log demo' : 'live'} copy: ${out} (server ${server}${selftest || keyLog ? '' : `, talk ${talkId}`}${replayUrl ? ', replaying' : ', glasses mic'}; token from ${tokenFile}, not shown)`)
console.log(`preview:   npx --yes @yodaos-pkg/aix-cli@0.13.0 preview ${out} --dev`)
if (replayUrl) console.log('Ctrl+C stops the replay server.')
