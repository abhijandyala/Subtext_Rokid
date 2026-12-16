<script def>
{
  "navigationBarTitleText": "Subtext self-test",
  "target": "_blank"
}
</script>

<script setup lang="ts">
// Step 6 self-test (lib/selftest.ts; docs/rokid/step6-selftest.md). Opening the page starts every
// check at once and the lens shows each result:
//   NET  the route (proxy = through the phone)   SOCK the header, pings and 3 minutes of audio up
//   MIC  frame size, interval, byte order, level KEYS each temple gesture's event.code
//   WAKE "Hi Rokid" blocked                     BATT level and drop over the run
// The socket never starts a session, so the server transcribes nothing and it costs nothing.
// Build it with `npm run live -- --server wss://<domain> --selftest`, which makes this the page
// the agent opens on. Every key is kept from Rokid until the four gestures are recorded; after
// that a double tap is Rokid's back again and closes the page.
import { LIVE } from '../../lib/config.ts'
import { startRecorder, wxRawSocket } from '../../lib/rokid-io.ts'
import { CHUNK_BYTES, Replayer } from '../../lib/replay.ts'
import { battLine, HOLD_MS, KeyCheck, MicCheck, netLine, pageLine, readNet, SocketCheck, summaryLine } from '../../lib/selftest.ts'
import type { Battery } from '../../lib/selftest.ts'

/** How often the lens redraws (level meter, timers). */
const TICK_MS = 500
/** How often the battery is read. */
const BATT_MS = 10000

const clock = {
  now: () => Date.now(),
  setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
  clearTimeout: (t: unknown) => clearTimeout(t as ReturnType<typeof setTimeout>),
}

function nav(): any {
  const g: any = globalThis
  return g.navigator
}

/** The battery, from navigator.getBattery() or wx.getBatteryInfo, whichever the runtime has. */
function readBattery(done: (b: Battery | null) => void) {
  const g: any = globalThis
  try {
    const n = nav()
    if (n && typeof n.getBattery === 'function') {
      n.getBattery()
        .then((b: any) => done({ level: Number(b.level), charging: !!b.charging }))
        .catch(() => done(null))
      return
    }
    const wx = g.wx
    if (wx && typeof wx.getBatteryInfoSync === 'function') {
      const b = wx.getBatteryInfoSync()
      return done({ level: Number(b.level) / 100, charging: !!b.isCharging })
    }
    if (wx && typeof wx.getBatteryInfo === 'function') {
      wx.getBatteryInfo({ success: (b: any) => done({ level: Number(b.level) / 100, charging: !!b.isCharging }), fail: () => done(null) })
      return
    }
  } catch (e) {
    console.log(`[selftest] battery: ${String(e)}`)
  }
  done(null)
}

export default {
  data: {
    lines: [] as unknown[],
  },

  onLoad() {
    this.startedAt = Date.now()
    this.reported = false
    this.target = ''
    this.targets = [] as string[]
    this.battStart = null as Battery | null
    this.battNow = null as Battery | null
    this.mic = new MicCheck()
    this.keys = new KeyCheck()
    this.sock = new SocketCheck({ server: LIVE.server, token: LIVE.token, openRaw: wxRawSocket, clock, holdMs: HOLD_MS, onChange: () => this.draw() })
    this.recorder = null as { stop(): void } | null
    this.replayer = null as Replayer | null
    this.sock.start()
    this.startMic()
    readBattery(b => {
      this.battStart = b
      this.battNow = b
    })
    this.battTimer = setInterval(() => readBattery(b => (this.battNow = b)), BATT_MS)
    this.tick = setInterval(() => this.draw(), TICK_MS)
    this.draw()
  },

  /** Every mic frame is measured, and goes up the socket while it's held. */
  onFrame(buf: ArrayBuffer) {
    ;(this.mic as MicCheck).frame(buf, Date.now())
    ;(this.sock as SocketCheck).sendAudio(buf)
  },

  startMic() {
    const mic = this.mic as MicCheck
    mic.start(Date.now())
    if (LIVE.replayUrl) {
      // Simulator only: a recording stands in for the mic, looped until the test is done.
      fetch(LIVE.replayUrl)
        .then(r => r.arrayBuffer())
        // Whole 250 ms chunks only, so the loop never sends a short frame.
        .then(pcm => this.loopReplay(pcm.slice(0, pcm.byteLength - (pcm.byteLength % CHUNK_BYTES))))
        .catch(e => mic.fail(`replay: ${String(e)}`))
      return
    }
    this.recorder = startRecorder({
      frame: pcm => this.onFrame(pcm),
      ok: () => {},
      failed: reason => mic.fail(reason),
    })
    if (!this.recorder) mic.fail('no recorder (full screen only)')
  },

  loopReplay(pcm: ArrayBuffer) {
    if (this.reported) return
    const replayer = new Replayer(clock)
    this.replayer = replayer
    replayer.play(pcm, chunk => this.onFrame(chunk), () => this.loopReplay(pcm))
  },

  draw() {
    const now = Date.now()
    const sock = this.sock as SocketCheck
    const mic = this.mic as MicCheck
    const keys = this.keys as KeyCheck
    mic.watch(now)
    const summary = summaryLine(sock, mic, keys, now, this.startedAt)
    const net = readNet(nav())
    const text = [
      summary,
      pageLine(this.target, this.screenW(), this.screenH()),
      netLine(net),
      sock.line(now),
      mic.line(),
      keys.line(),
      keys.wakeLine(),
      battLine(this.battStart, this.battNow, now - this.startedAt),
    ]
    this.setData({ lines: text.map((t, i) => ({ key: String(i), text: t, cls: i === 0 ? 'head' : '' })) })
    if (!this.reported && summary.indexOf('DONE') >= 0) {
      this.reported = true
      this.stopMic()
      // One line with every result, for the notes (no token or URL in it).
      console.log(`[selftest] ${JSON.stringify({ net, sock: sock.report(now), mic: mic.report(), keys: keys.log, wake: keys.wake || null, batt: { start: this.battStart, now: this.battNow }, targets: this.targets, screen: [this.screenW(), this.screenH()], seconds: Math.round((now - this.startedAt) / 1000) })}`)
    }
  },

  screenW(): number {
    const g: any = globalThis
    return g.innerWidth || 0
  },

  screenH(): number {
    const g: any = globalThis
    return g.innerHeight || 0
  },

  // The host moves the page between the chat card (_current) and full screen (_blank). The mic
  // only works full screen, so a recorder refused in the card is tried again (docs: Target).
  onTargetChanged(target: string) {
    this.target = String(target || '')
    this.targets.push(this.target)
    console.log(`[selftest] target ${this.target}`)
    if (this.target === '_blank' && !this.reported && (this.mic as MicCheck).retry(Date.now())) {
      if (this.recorder) (this.recorder as { stop(): void }).stop()
      this.recorder = null
      this.startMic()
    }
    this.draw()
  },

  stopMic() {
    ;(this.mic as MicCheck).stop()
    if (this.recorder) (this.recorder as { stop(): void }).stop()
    if (this.replayer) (this.replayer as Replayer).stop()
    this.recorder = null
    this.replayer = null
  },

  onUnload() {
    clearInterval(this.tick)
    clearInterval(this.battTimer)
    this.stopMic()
    ;(this.sock as SocketCheck).stop()
  },

  onKeyDown(event: { code: string; preventDefault(): void }) {
    if ((this.keys as KeyCheck).key(event.code, 'down')) event.preventDefault()
    this.note(`key down ${event.code}`)
    this.draw()
  },

  onKeyUp(event: { code: string; preventDefault(): void }) {
    if ((this.keys as KeyCheck).key(event.code, 'up')) event.preventDefault()
    this.note(`key up ${event.code}`)
    this.draw()
  },

  // Each key event also goes to the server's log (SocketCheck.sendNote), timed from the start,
  // so the probe can be read with `railway logs` instead of off the lens.
  note(what: string) {
    const t = ((Date.now() - (this.startedAt as number)) / 1000).toFixed(2)
    ;(this.sock as SocketCheck).sendNote(`probe t=${t} ${what}`)
  },

  onVoiceWakeup(event: { keyword?: string; preventDefault(): void }) {
    event.preventDefault()
    ;(this.keys as KeyCheck).wake = event.keyword || 'wake'
    this.note(`wake ${event.keyword || '?'}`)
    this.draw()
  },

  // A click in aix preview or Studio's simulator counts as a temple tap.
  handleTap() {
    this.onKeyUp({ code: 'Enter', preventDefault: () => {} })
  },
}
</script>

<page>
  <view class="lens" bindtap="handleTap">
    <text ink:for="{{ lines }}" ink:key="key" class="line {{ item.cls }}">{{ item.text }}</text>
  </view>
</page>

<style>
.lens {
  display: flex;
  flex-direction: column;
  justify-content: flex-start;
  height: 100vh;
  padding: 14px 12px;
  background: #000000;
}

.line {
  font-family: monospace;
  font-size: 13px;
  line-height: 20px;
  color: #40ff5e;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.head {
  font-family: sans-serif;
  font-weight: 700;
  font-size: 15px;
  margin-bottom: 6px;
}
</style>
