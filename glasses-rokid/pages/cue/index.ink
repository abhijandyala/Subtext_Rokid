<script def>
{
  "navigationBarTitleText": "Subtext",
  "target": "_blank"
}
</script>

<script setup lang="ts">
// The lens during a pitch: label, cue, teammate and status lines, anchored to
// the bottom by default, the rest kept clear so the room stays visible. What to
// draw comes from lib/lines.ts (the G2 rules, fitted to the 456 px line by lib/fit.ts).
//
// Three modes:
//   - Demo (lib/config.ts empty, as committed): the view is a demo frame from
//     lib/demo.ts, and swipes step through the frames (lib/nav.ts).
//   - Standby (lib/config.ts with a server and token, no talkId: `npm run live`
//     without --talk, outside the repo): the phone runs the glasses. Opening
//     Subtext connects and shows "Ready · start on your phone"; the phone's Start
//     (device_start) starts the pitch with the phone's settings, End
//     (device_end) ends it, Hide/Show (lens_action) hide or bring back the cue.
//     After the review, the page goes back to standby on a fresh socket, so the
//     next Start works without reopening Subtext (lib/live.ts).
//   - Live with a talkId (aix preview, simulator tests): opening the page starts
//     that talk at once, as before standby.
//   In both live modes the glasses' mic streams to the deployed speech-service
//   and the view is the server's cues through the G2 cue rules (lib/live.ts,
//   lib/g2/, lib/rokid-io.ts), shaped by the phone's lens settings
//   (lib/lens-settings.ts, lib/auto-hide.ts). Swipe forward twice to end
//   (lib/end-swipe.ts). Closing the page mid-pitch does not end a pitch the phone
//   started: opening Subtext again within a minute rejoins it (lib/live.ts).
//
// Input (lib/taps.ts, lib/swipe.ts; keys as the real glasses send them, Dec 16 device test):
// a temple tap (Enter) hides the line in focus, the cue first, then the teammate note, and a
// dim "1 hidden" follows the status while anything is hidden (controls.tap 'nothing' turns the
// tap off); a swipe back (ArrowLeft + ArrowUp, one swipe) brings a hidden line back exactly as
// the phone's Show does, the cue first. A tap or swipe back that finds nothing to act on lights
// the status line up for a moment ("Listening"), so the wearer sees it registered and doesn't
// tap again: a double tap is Rokid's back, and Rokid closes Subtext on it whatever the page does.
// The status line also shows for a few seconds at Start (and after a rejoin), even when the
// settings keep it for problems only. A new cue on the lens shows every line again.
//
// The corner timer (settings lens.timer, Dec 19; lib/clock.ts): from the server's session_clock the
// page ticks one small text once a second, in the corner away from the cue block (top right; bottom
// right when the block sits at the top), in its own row of the frame so it never covers a line.
// Dim, full and bold once over the limit; none outside a pitch, on the big status screens, or off.
// AIUI's TypeScript can't mix type and value names in one import, so they're split.
import { hideFocus, initialTaps, onKey, showHidden } from '../../lib/taps.ts'
import type { TapState } from '../../lib/taps.ts'
import { lensLines, pageRows } from '../../lib/lines.ts'
import { DEMO_FRAMES } from '../../lib/demo.ts'
import type { DemoPhase } from '../../lib/demo.ts'
import type { LensView } from '../../lib/view.ts'
import { onNavSwipe } from '../../lib/nav.ts'
import { AGENT_VERSION, LIVE } from '../../lib/config.ts'
import { LiveSession } from '../../lib/live.ts'
import type { LensAction } from '../../lib/live.ts'
import { onEndSwipe } from '../../lib/end-swipe.ts'
import { onSwipeKey } from '../../lib/swipe.ts'
import type { LastArrow } from '../../lib/swipe.ts'
import { Replayer } from '../../lib/replay.ts'
import { readBatteryPct, startRecorder, wxOpenSocket } from '../../lib/rokid-io.ts'
import { KeyLog, keyNote } from '../../lib/keylog.ts'
import { NO_TIMER, lensClass, lensLook, shapeView, timerRow } from '../../lib/lens-settings.ts'
import type { LensLook, TimerRow } from '../../lib/lens-settings.ts'
import { msToNextTick } from '../../lib/clock.ts'
import { AutoHide } from '../../lib/auto-hide.ts'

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
/** Live without a talk: wait for the phone's Start. */
const STANDBY = LIVE_MODE && LIVE.talkId === ''
/** Demo mode: swipes step through lib/demo.ts frames and a hint line shows. */
const DEMO = !LIVE_MODE
/** Debug line with the frame id (or link state) and the last key. The phone's
 *  lens.debug setting turns it on for one pitch; this forces it on everywhere. */
const DEBUG = false
/** Demo mode: keep "Hi Rokid" / "乐奇" and the touch wake from opening Rokid's
 *  assistant over the cues (docs: Events, 1-framework/open-agent-format/page/events,
 *  "To intercept the host's default behavior, call event.preventDefault()").
 *  Live modes block it during a pitch only, as controls.block_wake says. */
const WAKE_GUARD = true
/** The demo frame the page opens on. */
const START_FRAME = 0
/** How long the status line lights up after a tap or swipe back that found nothing to act on. */
const FLASH_MS = 900
/** How long it shows at Start, so the wearer knows the pitch is running. */
const START_SHOW_MS = 3000
/** Standby: "Ended · review on phone" stays at least this long before "Ready" again. */
const ENDED_HOLD_MS = 2500
/** How often the battery is read for device_hello. */
const BATTERY_MS = 30000

const clock = {
  now: () => Date.now(),
  setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
  clearTimeout: (t: unknown) => clearTimeout(t as ReturnType<typeof setTimeout>),
}

export default {
  data: {
    lensStyle: LENS_HEIGHT === 'viewport' ? 'height: 100vh' : `height: ${LENS_HEIGHT}px`,
    lensCls: 'lens pos-bottom',
    frameCls: 'frame fr-bottom',
    timer: '',
    timerCls: '',
    timerTop: false,
    timerBottom: false,
    hint: DEMO ? 'Tap to hide · swipe for the next frame' : '',
    debug: DEBUG,
    debugText: '',
    rows: [] as unknown[],
  },

  onLoad() {
    this.taps = initialTaps() as TapState
    this.frame = START_FRAME
    this.flash = false
    this.flashUntil = 0
    /** Until when the status is drawn big after Start (lib/view.ts hero). */
    this.startUntil = 0
    this.flashTimer = null as ReturnType<typeof setTimeout> | null
    /** The corner timer's next tick, and what it last drew. */
    this.timerTick = null as ReturnType<typeof setTimeout> | null
    this.lastTimer = NO_TIMER as TimerRow
    this.endArmedUntil = null as number | null
    this.lastArrow = null as LastArrow | null
    this.endHintTimer = null as ReturnType<typeof setTimeout> | null
    this.recycleTimer = null as ReturnType<typeof setTimeout> | null
    this.batteryTimer = null as ReturnType<typeof setTimeout> | null
    this.contentKey = ''
    this.lastKey = ''
    this.endedAt = 0
    this.battery = null as number | null
    // One id per page load: the phone sees the same glasses across pitches.
    this.deviceId = `rokid-${Date.now().toString(36)}`
    this.live = null as LiveSession | null
    this.recorder = null as { stop(): void } | null
    this.replayer = null as Replayer | null
    this.startedAt = Date.now()
    this.keyLog = null as KeyLog | null
    if (KEY_LOG) {
      const log = new KeyLog({ server: LIVE.server, token: LIVE.token, open: wxOpenSocket, setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms) })
      log.start()
      log.note(keyNote(0, 'open', `demo key log, frame ${this.frame}`))
      this.keyLog = log
    }
    this.autoHide = new AutoHide(clock, () => this.draw(this.lastKey))
    if (STANDBY) this.watchBattery()
    if (LIVE_MODE) this.startLive()
    this.draw('')
  },

  /** Live mode: connect. In standby the phone's Start starts the pitch; otherwise it starts
   *  when the socket opens. Either way onStart feeds the mic (or, in simulator tests, a
   *  recording) to the server. Called again after each pitch, for a fresh standby. */
  startLive() {
    if (this.live) (this.live as LiveSession).dispose()
    this.recycleTimer = null
    this.taps = initialTaps()
    this.contentKey = ''
    this.endArmedUntil = null
    this.endedAt = 0
    this.autoHide.reset()
    // Callbacks from a session the page has already replaced are dropped.
    const live: LiveSession = new LiveSession({
      server: LIVE.server,
      token: LIVE.token,
      talkId: LIVE.talkId,
      standby: STANDBY,
      deviceId: this.deviceId,
      agentVersion: AGENT_VERSION,
      battery: () => this.battery,
      openSocket: wxOpenSocket,
      clock,
      log: (line: string) => console.log(line),
      onChange: () => {
        if (this.live === live) this.onLiveChange()
      },
      onStart: () => {
        if (this.live !== live) return
        this.startAudio()
        this.startUntil = Date.now() + START_SHOW_MS
        this.flashStatus(START_SHOW_MS)
      },
      onLensAction: (action: LensAction) => {
        if (this.live === live) this.onLensAction(action)
      },
      onDone: () => {
        if (this.live === live) this.backToStandby()
      },
    })
    this.live = live
    live.start()
  },

  onLiveChange() {
    const live = this.live as LiveSession
    if (live.phase === 'ended') {
      this.stopAudio()
      if (!this.endedAt) this.endedAt = Date.now()
    }
    // Another device has the glasses' place: this page stops listening.
    if (live.replaced) this.stopAudio()
    this.draw(this.lastKey)
  },

  /** The pitch is over and its socket closed: show "Ended" a moment longer, then standby. */
  backToStandby() {
    this.stopAudio()
    if (!STANDBY) return
    const wait = Math.max(0, (this.endedAt || Date.now()) + ENDED_HOLD_MS - Date.now())
    this.recycleTimer = setTimeout(() => {
      this.startLive()
      this.draw('')
    }, wait)
  },

  /** The phone's Hide (like a temple tap) and Show (the hidden cue comes back). */
  onLensAction(action: LensAction) {
    const { view } = this.current()
    if (action === 'hide') this.taps = hideFocus(this.taps, view).state
    else this.bringBack()
    this.draw(`phone ${action}`)
  },

  /** The phone's Show and the swipe back, one rule: a cue the auto-hide took away comes back
   *  first, then a cue a tap hid, then the last hidden line. False when nothing was hidden. */
  bringBack(): boolean {
    if (this.autoHide.reveal() && !this.taps.hidden.cue) return true
    const r = showHidden(this.taps)
    this.taps = r.state
    return r.action !== 'nothing-to-recall'
  },

  watchBattery() {
    readBatteryPct((pct: number | null) => {
      this.battery = pct
    })
    this.batteryTimer = setTimeout(() => this.watchBattery(), BATTERY_MS)
  },

  startAudio() {
    const live = this.live as LiveSession
    if (this.recorder || this.replayer) return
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

  /** Stop the mic; the next pitch starts a new recorder. */
  stopAudio() {
    if (this.recorder) this.recorder.stop()
    if (this.replayer) this.replayer.stop()
    this.recorder = null
    this.replayer = null
  },

  /** The phone's settings for this pitch as the page applies them (before Start: today's look). */
  look(): LensLook {
    const live = this.live as LiveSession | null
    return lensLook(live ? live.settings : null, DEBUG)
  },

  /** What to draw now: the live view shaped by the settings, or the current demo frame. */
  current(): { view: LensView; phase: DemoPhase; id: string } {
    const live = this.live as LiveSession | null
    if (live) {
      const extra = live.dropped ? ` · ${live.dropped} dropped` : ''
      const pitching = live.phase === 'live'
      const shaped = shapeView(live.view(), this.look(), pitching, this.autoHide.hidden, this.flash)
      // Big status when it is all there is to read: standby, connecting, ended, and just after Start.
      const view = !pitching || Date.now() < this.startUntil ? { ...shaped, hero: true } : shaped
      return { view, phase: live.phase, id: `${live.stage} · ${live.link} · ${live.sent} sent${extra}` }
    }
    const frame = DEMO_FRAMES[this.frame]
    return { view: frame.view, phase: frame.phase, id: frame.id }
  },

  /** Recompute every row for the current view and taps, then one setData
   *  (docs: 0-guide/performance/runtime). */
  draw(lastKey: string) {
    const live = this.live as LiveSession | null
    const look = this.look()
    if (live) {
      // A different cue or note on the lens: like a new frame, every line shows again.
      const key = live.contentKey()
      if (key !== this.contentKey) {
        this.contentKey = key
        this.taps = initialTaps()
      }
      this.autoHide.track(live.phase === 'live' ? live.cueId() : null, look.autoHideMs)
    }
    const { view, id } = this.current()
    this.lastKey = lastKey
    const hint = DEMO ? 'Tap to hide · swipe for the next frame' : this.endArmedUntil !== null ? 'Swipe forward again to end' : ''
    const lines = lensLines(view, this.taps.hidden, { flash: this.flash, fonts: look.fonts, bright: look.bright })
    const timer = this.timerNow(look)
    this.lastTimer = timer
    this.setData({
      rows: pageRows(lines, look.fonts, look.bright),
      lensCls: lensClass(look),
      frameCls: `frame fr-${look.position}`,
      debug: look.debug,
      debugText: lastKey ? `${id} · key ${lastKey}` : id,
      hint,
      timer: timer.text,
      timerCls: timer.cls,
      timerTop: timer.corner === 'top',
      timerBottom: timer.corner === 'bottom',
    })
    this.scheduleTimerTick()
  },

  /** The corner timer now (lib/clock.ts): none in the demo, outside a pitch, or on the big status
   *  screen just after Start (the same rule as current()'s hero). */
  timerNow(look: LensLook): TimerRow {
    const live = this.live as LiveSession | null
    if (!live) return NO_TIMER
    const hero = live.phase !== 'live' || Date.now() < this.startUntil
    return timerRow(live.timer(), look, hero)
  },

  /** Tick the timer just after its shown second changes. Every draw reschedules it (a new
   *  session_clock may have moved the second); nothing is scheduled while no timer shows. */
  scheduleTimerTick() {
    if (this.timerTick) clearTimeout(this.timerTick)
    this.timerTick = null
    const live = this.live as LiveSession | null
    if (!live || !live.pitchClock || (this.lastTimer as TimerRow).corner === '') return
    this.timerTick = setTimeout(() => {
      this.timerTick = null
      this.tickTimer()
    }, msToNextTick(live.pitchClock, Date.now()))
  },

  /** One tick: only the timer's own text and classes change (one small setData), unless it
   *  appeared, went away or moved corner, which takes a full draw. */
  tickTimer() {
    const was = this.lastTimer as TimerRow
    const now = this.timerNow(this.look())
    if (now.corner !== was.corner) return this.draw(this.lastKey)
    if (now.text !== was.text || now.cls !== was.cls) this.setData({ timer: now.text, timerCls: now.cls })
    this.lastTimer = now
    this.scheduleTimerTick()
  },

  /** Light the status line up for a moment (and show it even when the settings keep it for
   *  problems only), then draw it normally again. A longer flash is never cut short. */
  flashStatus(ms: number) {
    const until = Date.now() + ms
    if (this.flash && until <= this.flashUntil) return
    if (this.flashTimer) clearTimeout(this.flashTimer)
    this.flash = true
    this.flashUntil = until
    this.flashTimer = setTimeout(() => {
      this.flash = false
      this.flashTimer = null
      this.draw(this.lastKey)
    }, ms)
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
    if (this.timerTick) clearTimeout(this.timerTick)
    if (this.endHintTimer) clearTimeout(this.endHintTimer)
    if (this.recycleTimer) clearTimeout(this.recycleTimer)
    if (this.batteryTimer) clearTimeout(this.batteryTimer)
    this.autoHide.stop()
    this.stopAudio()
    this.logKey('close', `page closed on frame ${this.frame}`)
    if (this.keyLog) (this.keyLog as KeyLog).stop()
    // Closing Subtext mid-pitch leaves a phone-run pitch waiting to be rejoined (lib/live.ts).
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
        // Bring a hidden line back, as the phone's Show does. An armed end is left to run out
        // (lib/end-swipe.ts).
        if (!this.bringBack()) this.flashStatus(FLASH_MS)
      }
      this.draw(code)
      return true
    }
    // controls.tap 'nothing': the tap is still kept from Rokid, but hides nothing.
    if (code === 'Enter' && phase === 'live' && this.look().tap === 'nothing') {
      this.logKey(`key up ${code}`, 'tap off in settings')
      this.draw(code)
      return true
    }
    const r = onKey(this.taps, code, now, { view, phase })
    // A tap that found nothing to hide (the cue already left the lens): show that it registered.
    if (code === 'Enter' && phase === 'live' && r.action === 'none' && r.state !== this.taps) this.flashStatus(FLASH_MS)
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
  // is open: keep Rokid's assistant from covering the cues. Live: during a pitch, if the
  // phone's controls.block_wake says so; in standby the wearer can still use Rokid.
  onVoiceWakeup(event: { keyword?: string; preventDefault(): void }) {
    const live = this.live as LiveSession | null
    const block = live ? live.phase === 'live' && this.look().blockWake : WAKE_GUARD
    if (!block) return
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
  <!-- The frame is the full lens: the corner timer in its own row (top, or bottom when the cue
       block sits at the top) and the cue block filling the rest, so the two never overlap. -->
  <view class="{{ frameCls }}" style="{{ lensStyle }}" bindtap="handleTap">
    <text ink:if="{{ timerTop }}" class="{{ timerCls }} tm-top">{{ timer }}</text>
    <view class="{{ lensCls }}">
      <block ink:for="{{ rows }}" ink:key="key">
        <!-- Ink draws a <text> nested in a <text> on top of it, so the sender and
             the note are two texts side by side in a row. -->
        <view ink:if="{{ item.mate }}" class="mate-row {{ item.cls }}">
          <text class="who {{ item.size }} {{ item.whoCls }}">{{ item.sender }} · </text>
          <text class="line body {{ item.size }}">{{ item.body }}</text>
        </view>
        <!-- Status with the hidden marker: the marker is never cut and stays dim. -->
        <view ink:elif="{{ item.marker }}" class="marker-row {{ item.cls }}">
          <text class="line grow {{ item.size }}">{{ item.text }}</text>
          <text class="marker {{ item.size }} {{ item.markerCls }}">{{ item.marker }}</text>
        </view>
        <text ink:else class="line {{ item.cls }} {{ item.size }}">{{ item.text }}</text>
      </block>
      <text class="hint" ink:if="{{ hint }}">{{ hint }}</text>
      <text class="debug" ink:if="{{ debug }}">{{ debugText }}</text>
    </view>
    <text ink:if="{{ timerBottom }}" class="{{ timerCls }} tm-bottom">{{ timer }}</text>
  </view>
</page>

<style>
/* Rokid monochrome green: one colour, hierarchy by opacity (100 / 60 / 40 %),
   black is see-through. (docs: 6-design/visual/monochrome; aiui-notes Q3)
   Settings switch classes, never this block: position (pos-*), text size (px*),
   brightness (op-*); only single-class selectors, so no rule depends on the cascade. */
.frame {
  display: flex;
  flex-direction: column;
  background: #000000;
}
/* The frame's own anchoring only matters if the block didn't grow to fill it: then the block
   (and a top timer with it) still sits where lens.position says. */
.fr-bottom { justify-content: flex-end; }
.fr-middle { justify-content: center; }
.fr-top { justify-content: flex-start; }
/* The cue block: fills the frame below (or above) the timer row and anchors its lines by position. */
.lens {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  padding: 0 12px;
  background: #000000;
}
.pos-bottom {
  justify-content: flex-end;
  padding-bottom: 14px;
}
.pos-middle { justify-content: center; }
.pos-top {
  justify-content: flex-start;
  padding-top: 14px;
}

/* Text sizes (lib/lens-settings.ts TEXT_SIZES; lib/fit.ts fits to the same px). */
.px13 { font-size: 13px; }
.px15 { font-size: 15px; }
.px16 { font-size: 16px; }
.px18 { font-size: 18px; }
.px20 { font-size: 20px; }
.px22 { font-size: 22px; }
.px24 { font-size: 24px; }
.px25 { font-size: 25px; }
.px28 { font-size: 28px; }
.px32 { font-size: 32px; }
.px44 { font-size: 44px; }
.px50 { font-size: 50px; }
.px56 { font-size: 56px; }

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
  font-weight: 600;
  margin-bottom: 2px;
}

.cue {
  font-family: monospace;
  font-weight: 700;
}

/* The steady next line (Dec 19): the wearer's own words, so a readable sans-serif rather
   than the cue's monospace, over up to two rows that lib/fit.ts wrapRows() already broke. */
.steady {
  font-family: sans-serif;
  font-weight: 600;
}

/* The big status outside a pitch and just after Start: "Ready", then "Start on your phone". */
.hero {
  font-family: sans-serif;
  font-weight: 700;
  margin-top: 10px;
}
.heroSub {
  font-family: sans-serif;
  font-weight: 600;
  margin-top: 2px;
}

/* Wider gap before the teammate line: it comes from somewhere else (G2 layout.ts). */
.mate {
  font-family: sans-serif;
  margin-top: 10px;
}

.status {
  font-family: sans-serif;
  margin-top: 10px;
}

.op-100 { color: #40ff5e; }
.op-60 { color: rgba(64, 255, 94, 0.6); }
.op-40 { color: rgba(64, 255, 94, 0.4); }

/* Teammate row: the sender keeps its width and stays at 60 % (100 % bright)
   whatever the note's step; the note takes the rest and inherits the row's step. */
.mate-row {
  display: flex;
  flex-direction: row;
}
.who {
  flex-shrink: 0;
  font-family: sans-serif;
  white-space: pre;
}
.body {
  flex: 1;
  min-width: 0;
  font-family: sans-serif;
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
  font-weight: 400;
}

/* The corner timer (Dec 19): one small line at the right edge, in its own row of the frame.
   Size and opacity come as px* / op-* classes; over the limit it is op-100 and bold. */
.timer {
  align-self: flex-end;
  flex-shrink: 0;
  text-align: right;
  white-space: nowrap;
  font-family: sans-serif;
  margin-right: 12px;
}
.tm-top { margin-top: 6px; }
.tm-bottom { margin-bottom: 8px; }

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
