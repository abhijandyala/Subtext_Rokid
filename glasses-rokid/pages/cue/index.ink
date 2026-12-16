<script def>
{
  "navigationBarTitleText": "Subtext",
  "target": "_blank"
}
</script>

<script setup lang="ts">
// The lens during a pitch: label, cue, teammate and status lines anchored to
// the bottom, the top kept clear so the room stays visible. What to draw comes
// from lib/lines.ts (the G2 rules, fitted to the 456 px line by lib/fit.ts).
//
// Two modes:
//   - Demo (lib/config.ts empty, as committed): the view is a demo frame from
//     lib/demo.ts, and swipes step through the frames (lib/nav.ts).
//   - Live (Step 4; lib/config.ts filled in by tools/make-live.mjs, outside the
//     repo): opening the page starts a pitch. The glasses' mic streams to the
//     deployed speech-service and the view is the server's cues, through the
//     G2 cue rules (lib/live.ts, lib/g2/, lib/rokid-io.ts). Swipe forward twice to end
//     (lib/end-swipe.ts); closing the page ends it too.
//
// Input (lib/taps.ts, lib/swipe.ts; keys as the real glasses send them, Dec 16 device test):
// a temple tap (Enter) hides the line in focus, the cue first, then the teammate note, and a
// dim "1 hidden" follows the status while anything is hidden; a swipe back (ArrowLeft +
// ArrowUp, one swipe) brings back the last hidden line, or flashes the status line when there
// is nothing to bring back. A double tap is Rokid's back: Rokid closes Subtext on it whatever
// the page does, which ends the pitch. A new cue on the lens shows every line again.
// AIUI's TypeScript can't mix type and value names in one import, so they're split.
import { initialTaps, onKey, recall } from '../../lib/taps.ts'
import type { TapState } from '../../lib/taps.ts'
import { lensLines, pageRows } from '../../lib/lines.ts'
import { DEMO_FRAMES } from '../../lib/demo.ts'
import type { DemoPhase } from '../../lib/demo.ts'
import type { LensView } from '../../lib/view.ts'
import { onNavSwipe } from '../../lib/nav.ts'
import { LIVE } from '../../lib/config.ts'
import { LiveSession } from '../../lib/live.ts'
import { onEndSwipe } from '../../lib/end-swipe.ts'
import { onSwipeKey } from '../../lib/swipe.ts'
import type { LastArrow } from '../../lib/swipe.ts'
import { Replayer } from '../../lib/replay.ts'
import { startRecorder, wxOpenSocket } from '../../lib/rokid-io.ts'
import { KeyLog, keyNote } from '../../lib/keylog.ts'

/** Height the cue block is anchored in. 'viewport' (100vh) follows whatever
 *  full-screen container the host gives: 480 × 352 in aix preview (the docs'
 *  _blank reference) and in Studio's simulator, which draws the page at
 *  480 × 352 mid-way down its 480 × 640 glasses frame. A number pins it in px,
 *  e.g. 352 if the bottom of a taller lens turns out to be uncomfortable to read.
 *  Ink shrinks a too-tall block to the viewport, so a number above the screen
 *  height acts like 'viewport'. (Step 2 card 09; aiui-notes Q3, Layout height.) */
const LENS_HEIGHT: number | 'viewport' = 'viewport'
/** Live mode when lib/config.ts has a server and a token; otherwise the demo. */
const LIVE_MODE = LIVE.server !== '' && LIVE.token !== '' && !LIVE.keyLog
/** Demo build that logs every temple key to the server (make-live --keylog; lib/keylog.ts). */
const KEY_LOG = !LIVE_MODE && LIVE.keyLog && LIVE.server !== '' && LIVE.token !== ''
/** Demo mode: swipes step through lib/demo.ts frames and a hint line shows. */
const DEMO = !LIVE_MODE
/** Demo hint; the key-log build adds its commit, so the lens shows which build is running.
 *  Plain + on purpose: the build with a template literal nested in another one (1.0.8) would not
 *  install on the glasses, though aix preview ran it. */
const HINT = DEMO ? 'Tap to hide · swipe for the next frame' + (KEY_LOG ? ' · ' + LIVE.build : '') : ''
/** Debug line with the frame id (or link state) and the last key. Off for the demo video. */
const DEBUG = true
/** Keep "Hi Rokid" / "乐奇" and the touch wake from opening Rokid's assistant over
 *  the cues (docs: Events, 1-framework/open-agent-format/page/events,
 *  "To intercept the host's default behavior, call event.preventDefault()"). */
const WAKE_GUARD = true
/** The demo frame the page opens on. */
const START_FRAME = 0
/** How long the status line flashes after a swipe back with nothing to bring back. */
const FLASH_MS = 500

const clock = {
  now: () => Date.now(),
  setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
  clearTimeout: (t: unknown) => clearTimeout(t as ReturnType<typeof setTimeout>),
}

export default {
  data: {
    lensStyle: LENS_HEIGHT === 'viewport' ? 'height: 100vh' : `height: ${LENS_HEIGHT}px`,
    hint: HINT,
    debug: DEBUG,
    rows: [] as unknown[],
    frameId: '',
    lastKey: '',
  },

  onLoad() {
    this.taps = initialTaps() as TapState
    this.frame = START_FRAME
    this.flash = false
    this.flashTimer = null as ReturnType<typeof setTimeout> | null
    this.endArmedUntil = null as number | null
    this.lastArrow = null as LastArrow | null
    this.endHintTimer = null as ReturnType<typeof setTimeout> | null
    this.contentKey = ''
    this.live = null as LiveSession | null
    this.recorder = null as { stop(): void } | null
    this.replayer = null as Replayer | null
    this.startedAt = Date.now()
    this.keyLog = null as KeyLog | null
    if (KEY_LOG) {
      const log = new KeyLog({ server: LIVE.server, token: LIVE.token, open: wxOpenSocket, setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms) })
      log.start()
      log.note(keyNote(0, 'open', `demo key log, build ${LIVE.build}, frame ${this.frame}`))
      this.keyLog = log
    }
    if (LIVE_MODE) this.startLive()
    this.draw('')
  },

  /** Live mode: connect, then feed the mic (or, in simulator tests, a recording) to the server. */
  startLive() {
    const live = new LiveSession({
      server: LIVE.server,
      token: LIVE.token,
      talkId: LIVE.talkId,
      openSocket: wxOpenSocket,
      clock,
      log: (line: string) => console.log(line),
      onChange: () => this.onLiveChange(),
    })
    this.live = live
    live.start()
  },

  onLiveChange() {
    const live = this.live as LiveSession
    // The session starts when the socket first opens: start the audio then.
    if (live.link === 'open' && !this.recorder && !this.replayer && live.phase === 'live') this.startAudio()
    if (live.phase === 'ended') this.stopAudio()
    this.draw(this.lastKey)
  },

  startAudio() {
    const live = this.live as LiveSession
    if (LIVE.replayUrl) {
      const replayer = new Replayer(clock)
      this.replayer = replayer
      fetch(LIVE.replayUrl)
        .then(r => r.arrayBuffer())
        .then(pcm => {
          console.log(`[live] replaying ${pcm.byteLength} bytes from ${LIVE.replayUrl}`)
          replayer.play(pcm, chunk => live.pushAudio(chunk), () => clock.setTimeout(() => live.end(), 1500))
        })
        .catch(e => live.setMic(false, `replay: ${String(e)}`))
      return
    }
    this.recorder = startRecorder({
      frame: pcm => live.pushAudio(pcm),
      ok: () => live.setMic(true),
      failed: reason => live.setMic(false, reason),
    })
    if (!this.recorder) live.setMic(false, 'no recorder (full screen only)')
  },

  stopAudio() {
    if (this.recorder) this.recorder.stop()
    if (this.replayer) this.replayer.stop()
  },

  /** What to draw now: the live view, or the current demo frame. */
  current(): { view: LensView; phase: DemoPhase; id: string } {
    const live = this.live as LiveSession | null
    if (live) {
      const extra = live.dropped ? ` · ${live.dropped} dropped` : ''
      return { view: live.view(), phase: live.phase, id: `${live.link} · ${live.sent} sent${extra}` }
    }
    const frame = DEMO_FRAMES[this.frame]
    return { view: frame.view, phase: frame.phase, id: frame.id }
  },

  /** Recompute every row for the current view and taps, then one setData
   *  (docs: 0-guide/performance/runtime). */
  draw(lastKey: string) {
    const live = this.live as LiveSession | null
    if (live) {
      // A different cue or note on the lens: like a new frame, every line shows again.
      const key = live.contentKey()
      if (key !== this.contentKey) {
        this.contentKey = key
        this.taps = initialTaps()
      }
    }
    const { view, id } = this.current()
    this.lastKey = lastKey
    const hint = DEMO ? HINT : this.endArmedUntil !== null ? 'Swipe forward again to end' : ''
    this.setData({ rows: pageRows(lensLines(view, this.taps.hidden, { flash: this.flash })), frameId: id, lastKey, hint })
  },

  /** Light the status line up for FLASH_MS, then draw it normally again. */
  flashStatus() {
    if (this.flashTimer) clearTimeout(this.flashTimer)
    this.flash = true
    this.flashTimer = setTimeout(() => {
      this.flash = false
      this.flashTimer = null
      this.draw(this.lastKey)
    }, FLASH_MS)
  },

  // The host moves the page between the chat card (_current) and full screen (_blank). The mic
  // only works full screen: if the pitch started in the card and the recorder was refused, start
  // it again now (docs: Target; Step 6).
  onTargetChanged(target: string) {
    console.log(`[live] target ${target}`)
    const live = this.live as LiveSession | null
    if (target === '_blank' && live && live.phase === 'live' && live.link === 'open' && !this.recorder && !this.replayer) this.startAudio()
  },

  onUnload() {
    if (this.flashTimer) clearTimeout(this.flashTimer)
    if (this.endHintTimer) clearTimeout(this.endHintTimer)
    this.stopAudio()
    this.logKey('close', `page closed on frame ${this.frame}`)
    if (this.keyLog) (this.keyLog as KeyLog).stop()
    // Closing Subtext mid-pitch ends it: session_end, then the socket closes.
    if (this.live) (this.live as LiveSession).dispose()
  },

  press(code: string) {
    const now = Date.now()
    const { view, phase } = this.current()
    // Arrows: one physical swipe sends two (lib/swipe.ts), and it counts once. Every key goes
    // through onSwipeKey: a GlobalHook marks the start of the next gesture.
    const arrow = onSwipeKey(this.lastArrow as LastArrow | null, code, now)
    this.lastArrow = arrow.last
    if (arrow.arrow) {
      if (!this.live) {
        const from = this.frame
        const nav = onNavSwipe(this.frame, DEMO_FRAMES.length, arrow.swipe, DEMO)
        this.logKey(`key up ${code}`, arrow.swipe ? `swipe ${arrow.swipe}, frame ${from} → ${nav.index}` : 'rest of the same swipe')
        if (nav.changed) {
          this.frame = nav.index
          // A new frame is like a new cue arriving on G2: the lens shows again.
          this.taps = initialTaps()
        }
        if (nav.consumed) this.draw(code)
        return nav.consumed
      }
      // Live: during the pitch every arrow is ours; before Start and after End they're Rokid's.
      if (phase !== 'live') return false
      if (arrow.swipe === 'forward') {
        const swipe = onEndSwipe(this.endArmedUntil, 'forward', now, phase)
        this.endArmedUntil = swipe.armedUntil
        if (this.endHintTimer) clearTimeout(this.endHintTimer)
        // Take the "Swipe forward again" hint down when the arm runs out.
        if (swipe.armedUntil !== null) this.endHintTimer = setTimeout(() => {
          this.endArmedUntil = null
          this.draw(this.lastKey)
        }, swipe.armedUntil - now + 50)
        if (swipe.end) (this.live as LiveSession).end()
      } else if (arrow.swipe === 'back') {
        // Recall. An armed end is left to run out (lib/end-swipe.ts).
        const r = recall(this.taps, { view, phase })
        this.taps = r.state
        if (r.action === 'nothing-to-recall') this.flashStatus()
      }
      this.draw(code)
      return true
    }
    const r = onKey(this.taps, code, now, { view, phase })
    this.taps = r.state
    this.logKey(`key up ${code}`, `${r.action}${r.consumed ? '' : ', left to Rokid'}`)
    this.draw(code)
    return r.consumed
  },

  /** Key-log build only: one line to the server log (lib/keylog.ts). */
  logKey(event: string, what: string) {
    if (!this.keyLog) return
    ;(this.keyLog as KeyLog).note(keyNote((Date.now() - (this.startedAt as number)) / 1000, event, what))
  },

  // Key-log build only: key-down too, since Rokid may close the page before a key-up (the double tap).
  onKeyDown(event: { code: string; preventDefault(): void }) {
    this.logKey(`key down ${event.code}`, '')
  },

  onKeyUp(event: { code: string; preventDefault(): void }) {
    // Take over the keys we handle (Enter, GlobalHook, the arrows in demo mode and during a
    // live pitch) so Rokid does not also run its default. Backspace (the double tap) is never
    // ours: Rokid closes Subtext on it even when it's prevented (Dec 16 device test).
    if (this.press(event.code)) event.preventDefault()
  },

  // Voice wake ("Hi Rokid", "乐奇") or touch wake ("clickAiAssist") while the cue page
  // is open: keep Rokid's assistant from covering the cues. Still to verify on the
  // glasses that this works in the full-screen _blank page (aiui-notes Q4).
  onVoiceWakeup(event: { keyword?: string; preventDefault(): void }) {
    if (!WAKE_GUARD) return
    event.preventDefault()
    this.logKey(`wake ${event.keyword ?? '?'}`, 'blocked')
    this.draw(`wake ${event.keyword ?? '?'}`)
  },

  // A click in the browser preview or Studio's simulator counts as a temple tap.
  handleTap() {
    this.press('Enter')
  },
}
</script>

<page>
  <view class="lens" style="{{ lensStyle }}" bindtap="handleTap">
    <block ink:for="{{ rows }}" ink:key="key">
      <!-- Ink draws a <text> nested in a <text> on top of it, so the sender and
           the note are two texts side by side in a row. -->
      <view ink:if="{{ item.mate }}" class="mate-row {{ item.cls }}">
        <text class="who">{{ item.sender }} · </text>
        <text class="line body">{{ item.body }}</text>
      </view>
      <!-- Status with the hidden marker: the marker is never cut and stays dim. -->
      <view ink:elif="{{ item.marker }}" class="marker-row {{ item.cls }}">
        <text class="line grow">{{ item.text }}</text>
        <text class="marker">{{ item.marker }}</text>
      </view>
      <text ink:else class="line {{ item.cls }}">{{ item.text }}</text>
    </block>
    <text class="hint" ink:if="{{ hint }}">{{ hint }}</text>
    <text class="debug" ink:if="{{ debug && lastKey }}">{{ frameId }} · key {{ lastKey }}</text>
  </view>
</page>

<style>
/* Rokid monochrome green: one colour, hierarchy by opacity (100 / 60 / 40 %),
   black is see-through. (docs: 6-design/visual/monochrome; aiui-notes Q3) */
.lens {
  display: flex;
  flex-direction: column;
  justify-content: flex-end;
  padding: 0 12px 14px;
  background: #000000;
}

/* One line each, never wrapping. lib/fit.ts already fits the text; the
   ellipsis is a safety net for device fonts wider than the preview's. */
.line,
.hint,
.debug {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.label {
  font-family: sans-serif;
  font-size: 13px;
  font-weight: 600;
  margin-bottom: 2px;
}

.cue {
  font-family: monospace;
  font-size: 24px;
  font-weight: 700;
}

/* Wider gap before the teammate line: it comes from somewhere else (G2 layout.ts). */
.mate {
  font-family: sans-serif;
  font-size: 15px;
  margin-top: 10px;
}

.status {
  font-family: sans-serif;
  font-size: 13px;
  margin-top: 10px;
}

.op-100 { color: #40ff5e; }
.op-60 { color: rgba(64, 255, 94, 0.6); }
.op-40 { color: rgba(64, 255, 94, 0.4); }

/* Teammate row: the sender keeps its width and stays at 60 % whatever the
   note's step; the note takes the rest and inherits the row's step. */
.mate-row {
  display: flex;
  flex-direction: row;
}
.who {
  flex-shrink: 0;
  font-family: sans-serif;
  font-size: 15px;
  white-space: pre;
  color: rgba(64, 255, 94, 0.6);
}
.body {
  flex: 1;
  min-width: 0;
  font-family: sans-serif;
  font-size: 15px;
}

/* CHECK: Rokid's highlight card, since there is no red (spec decision 4). */
.check {
  border: 2px solid #40ff5e;
  border-radius: 8px;
  padding: 2px 8px;
  background: rgba(64, 255, 94, 0.08);
}

.bold { font-weight: 600; }

/* Status row with the "1 hidden" marker (review decision 2). */
.marker-row {
  display: flex;
  flex-direction: row;
}
.grow {
  flex-shrink: 1;
  min-width: 0;
}
.marker {
  flex-shrink: 0;
  white-space: pre;
  font-family: sans-serif;
  font-size: 13px;
  font-weight: 400;
  color: rgba(64, 255, 94, 0.4);
}

/* Demo only: how to drive it. Small and dim so the frame still reads as a real lens. */
.hint {
  font-family: sans-serif;
  font-size: 11px;
  color: rgba(64, 255, 94, 0.4);
  margin-top: 8px;
}

.debug {
  font-family: monospace;
  font-size: 11px;
  color: rgba(64, 255, 94, 0.4);
  margin-top: 6px;
}
</style>
