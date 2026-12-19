// npm run listen -- <recording (.wav, .m4a, .mp3…)> [--talk fixtures/demo-talk.json] [--semantic]
// Streams a recording in real time through the live pipeline with Deepgram, prints
// the timeline, and reports how far transcripts trail the audio.
import { fileURLToPath } from 'node:url'
import { aiEnabled, describeProvider } from '../src/ai/provider'
import { modelSemanticMatcher } from '../src/live/semantic'
import { DeepgramTranscriber } from '../src/live/transcriber'
import { defaultVad, sliceRms } from '../src/live/pause'
import { readWav, runWav, summarize, toWav } from '../src/replay/wav'

const args = process.argv.slice(2)
const opt = (n: string) => (args.includes(`--${n}`) ? args[args.indexOf(`--${n}`) + 1] : undefined)
const input = args.find((a, i) => /\.(wav|m4a|mp3|aiff?|caf|mp4|mov)$/i.test(a) && !args[i - 1]?.startsWith('--'))
if (!input) {
  console.error('usage: npm run listen -- <recording> [--talk fixtures/demo-talk.json] [--semantic]')
  process.exit(1)
}
const key = process.env.DEEPGRAM_API_KEY
if (!key) {
  console.error('DEEPGRAM_API_KEY is not set (add it to speech-service/.env).')
  process.exit(1)
}
const talkPath = opt('talk') ?? fileURLToPath(new URL('../fixtures/demo-talk.json', import.meta.url))
const semantic = args.includes('--semantic') && aiEnabled() ? modelSemanticMatcher(l => console.log(`         ${l}`)) : null
const wavPath = toWav(input)
const wav = readWav(wavPath)
console.log(`recording: ${input} (${wav.seconds.toFixed(1)} s, ${wav.sampleRate} Hz, ${wav.channels} ch → 16 kHz mono)`)
console.log(`transcriber: deepgram ${process.env.DEEPGRAM_MODEL ?? 'nova-3'} · live matching: ${semantic ? describeProvider() : 'off'}`)
console.log('streaming in real time…\n')

const result = await runWav({ wavPath, talkPath, transcriber: new DeepgramTranscriber(key, l => console.log(`         ${l}`)), semantic, print: l => console.log(l) })
const finals = result.review.transcript
console.log('\n--- transcript ---')
for (const u of finals) console.log(`${(u.start_ms / 1000).toFixed(1).padStart(5)}–${(u.end_ms / 1000).toFixed(1).padEnd(5)} s  ${u.text}`)
console.log('\n--- latency (wall clock vs audio clock) ---')
console.log(`first partial after words start: ${summarize(result.firstPartialMs)}`)
console.log(`final transcript after words end: ${summarize(result.finalLagMs)}`)

// What the lens shows at each pause: the main cue shown for it, plus the silence that caused it.
console.log('\n--- lens at each pause ---')
const speechEnds = finals.map(u => u.end_ms)
for (const p of result.session.pauses) {
  // On the lens at this pause: a cue shown at it, or an earlier one not yet cleared (cues persist).
  const fresh = result.session.cueHistory.find(c => c.slot === 'main' && c.shown_pause === p.pause_id)
  const held = fresh ?? [...result.session.cueHistory].reverse().find(c => c.slot === 'main' && c.shown_ms !== undefined && c.shown_ms < p.start_ms && (!c.cleared || c.cleared.at_ms > p.start_ms))
  const lastWords = Math.max(...speechEnds.filter(e => e <= p.start_ms + 50), 0)
  const what = held ? `${held.label} | ${held.text}${fresh ? '' : ' (still showing)'}` : '(no AI cue; a teammate note could show)'
  console.log(`${(p.start_ms / 1000).toFixed(1).padStart(5)} s  ${p.pause_id.padEnd(5)} turn ${p.turn_id}  ${what}${lastWords ? `   [words ended ${((p.start_ms - lastWords) / 1000).toFixed(1)} s before]` : ''}`)
}

// Speech levels vs the threshold: voice measured only inside transcribed words, room only outside.
const vad = defaultVad()
const slices = sliceRms(wav.pcm16k)
const inSpeech = (i: number) => finals.some(u => i * 20 >= u.start_ms && i * 20 < u.end_ms)
const voice = slices.filter((_, i) => inSpeech(i)).sort((a, b) => a - b)
const room = slices.filter((_, i) => !inSpeech(i)).sort((a, b) => a - b)
const pct = (xs: number[], p: number) => (xs.length ? Math.round(xs[Math.min(xs.length - 1, Math.floor((xs.length * p) / 100))]) : 0)
const enter = Math.max(vad.minRms, pct(room, 50) * vad.noiseRatio)
console.log('\n--- speech levels (RMS, 20 ms slices) ---')
console.log(`room (median outside speech): ${pct(room, 50)} · voice median / loud (90th): ${pct(voice, 50)} / ${pct(voice, 90)}`)
console.log(`threshold: start speech at ${Math.round(enter)}, keep going above ${Math.round(enter / 2)} (VAD_MIN_RMS=${vad.minRms}, room ×${vad.noiseRatio})`)
const margin = pct(voice, 50) / Math.max(1, enter)
console.log(margin >= 1.5 ? `OK: your median voice is ${margin.toFixed(1)}× the start threshold` : `LOW: your median voice is only ${margin.toFixed(1)}× the start threshold; try VAD_MIN_RMS=${Math.max(100, Math.round(pct(voice, 50) / 2))} in .env`)
const rv = result.review.review
console.log('\n--- review ---')
for (const [k, items] of Object.entries({ answered: rv.answered_questions, open: rv.open_questions, strength: rv.strengths, missed: rv.missed_points, teammate: rv.teammate_missed ?? [] })) for (const it of items) console.log(`${k.padEnd(9)} ${it.text}`)
console.log(`pauses detected: ${result.session.pauses.length} · utterances: ${finals.length}`)
process.exit(0)
