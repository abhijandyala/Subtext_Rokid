// The glasses' own APIs (wx.connectSocket and the microphone recorder), wrapped for lib/live.ts.
// Only the cue page calls these; the tests use fakes. wx.connectSocket can send upgrade headers
// (the Web WebSocket can't), so the token goes in Authorization (docs/rokid/aiui-notes.md,
// WebSocket). `wx` is read from globalThis: Ink keeps `declare const wx` as a const with no value,
// which QuickJS refuses (lib/ink-syntax.test.ts lists what Ink can't run).

export interface SocketEvents {
  onOpen(): void
  onMessage(data: string | ArrayBuffer): void
  onClose(code: number | null, reason: string): void
}

export interface WxSocket {
  send(data: string | ArrayBuffer): void
  close(): void
}

export interface RecorderEvents {
  frame(pcm: ArrayBuffer): void
  ok(): void
  failed(reason: string): void
}

export interface Recorder {
  stop(): void
}

function wxApi(): any {
  const g: any = globalThis
  return g.wx
}

function describe(err: any): string {
  if (err && err.errMsg) return String(err.errMsg)
  if (err && err.message) return String(err.message)
  return String(err)
}

/** Set once the runtime has refused upgrade headers: from then on the token goes in ?token=. */
let headersRefused = false

/** The same socket URL with the token in the query instead of the Authorization header.
 *  speech-service accepts both and redacts ?token= in its logs. */
export function withQueryToken(url: string, headers: Record<string, string>): string {
  const auth = headers.Authorization || headers.authorization || ''
  const token = auth.indexOf('Bearer ') === 0 ? auth.slice(7) : ''
  if (!token) return url
  return url + (url.indexOf('?') >= 0 ? '&' : '?') + 'token=' + encodeURIComponent(token)
}

const HEADERS_REFUSED = /headers are not supported/i

/** wx.connectSocket with the token as an Authorization header. Where the runtime can't send
 *  headers (aix preview runs on the browser's WebSocket: "WebSocket custom headers are not
 *  supported by browser WebSocket", Dec 9), it reconnects at once with ?token= instead. The
 *  glasses' own runtime sends headers (docs/rokid/aiui-notes.md, WebSocket). */
export function wxOpenSocket(url: string, headers: Record<string, string>, on: SocketEvents): WxSocket {
  let task: any = null
  let opened = false
  let done = false
  function closed(code: number | null, reason: string) {
    if (done) return
    if (!opened && !headersRefused && HEADERS_REFUSED.test(reason)) {
      headersRefused = true
      connect()
      return
    }
    done = true
    on.onClose(code, reason)
  }
  function connect() {
    const mine = headersRefused ? wxApi().connectSocket({ url: withQueryToken(url, headers) }) : wxApi().connectSocket({ url: url, header: headers })
    task = mine
    mine.onOpen(function () {
      if (task !== mine) return
      opened = true
      on.onOpen()
    })
    mine.onMessage(function (res: any) {
      if (task !== mine) return
      on.onMessage(res && res.data !== undefined ? res.data : res)
    })
    mine.onClose(function (res: any) {
      if (task !== mine) return
      closed(res && typeof res.code === 'number' ? res.code : null, res && res.reason ? String(res.reason) : '')
    })
    mine.onError(function (err: any) {
      if (task !== mine) return
      closed(null, describe(err))
    })
  }
  connect()
  return {
    send(data: string | ArrayBuffer) {
      // Rokid's SocketTask.send takes the data itself, not WeChat's { data } (aix preview, Dec 9:
      // "TypeError: Expected String or ArrayBuffer/Uint8Array").
      task.send(data)
    },
    close() {
      done = true
      task.close({ code: 1000, reason: 'page closed' })
    },
  }
}

/** wx.connectSocket with exactly the headers given (none: no header option), and no fallback.
 *  The Step 6 self-test (lib/selftest.ts) uses it to learn whether the runtime sends headers. */
export function wxRawSocket(url: string, headers: Record<string, string>, on: SocketEvents): WxSocket {
  const opts: any = Object.keys(headers).length ? { url: url, header: headers } : { url: url }
  const task = wxApi().connectSocket(opts)
  let done = false
  function closed(code: number | null, reason: string) {
    if (done) return
    done = true
    on.onClose(code, reason)
  }
  task.onOpen(function () {
    if (!done) on.onOpen()
  })
  task.onMessage(function (res: any) {
    on.onMessage(res && res.data !== undefined ? res.data : res)
  })
  task.onClose(function (res: any) {
    closed(res && typeof res.code === 'number' ? res.code : null, res && res.reason ? String(res.reason) : '')
  })
  task.onError(function (err: any) {
    closed(null, describe(err))
  })
  return {
    send(data: string | ArrayBuffer) {
      task.send(data)
    },
    close() {
      done = true
      task.close({ code: 1000, reason: 'self-test done' })
    },
  }
}

/** For tests: forget that headers were refused. */
export function resetHeaderFallback() {
  headersRefused = false
}

/** Starts the glasses' microphone: 16 kHz mono PCM in 250 ms chunks (8,000 bytes each).
 *  Returns null when there's no recorder (not full screen, lifetime 'cut', or no mic). */
/** Dec 19: the default mic mode ('wearer') beamforms onto the wearer and drops a judge's question
 *  from across the table. Ask for every direction; the wearer is still the loudest voice. */
export const MIC_MODE = 'omnidirectional'
const PCM_OPTS = { sampleRate: 16000, numberOfChannels: 1, format: 'pcm', frameSize: 250 }

export function startRecorder(on: RecorderEvents): Recorder | null {
  const wx = wxApi()
  const media = wx ? wx.media : undefined
  const rm = media && media.getRecorderManager ? media.getRecorderManager() : undefined
  if (!rm) return null
  let frames = 0
  let plain = false
  // The docs only show microphoneMode on getUserMedia. If the recorder refuses it before any
  // audio arrives, start again without it, so the mic never ends up off because of it.
  const startPlain = () => {
    plain = true
    try {
      rm.start(PCM_OPTS)
    } catch (e) {
      on.failed(describe(e))
    }
  }
  rm.onFrameRecorded(function (res: any) {
    frames++
    on.frame(res.frameBuffer)
  })
  if (typeof rm.onStart === 'function') {
    rm.onStart(function () {
      on.ok()
    })
  }
  if (typeof rm.onError === 'function') {
    rm.onError(function (err: any) {
      if (!plain && frames === 0) return startPlain()
      on.failed(describe(err))
    })
  }
  try {
    rm.start({ ...PCM_OPTS, microphoneMode: MIC_MODE, echoCancellation: false })
  } catch (e) {
    startPlain()
  }
  return {
    stop() {
      rm.stop()
    },
  }
}

/** Battery in % (0–100) for device_hello, from navigator.getBattery() or wx.getBatteryInfo,
 *  whichever the runtime has (the self-test page reads it the same way). null: not readable. */
export function readBatteryPct(done: (pct: number | null) => void) {
  const g: any = globalThis
  const ok = (v: number) => done(isFinite(v) ? Math.round(v) : null)
  try {
    const n = g.navigator
    if (n && typeof n.getBattery === 'function') {
      n.getBattery()
        .then(function (b: any) {
          ok(Number(b.level) * 100)
        })
        .catch(function () {
          done(null)
        })
      return
    }
    const wx = wxApi()
    if (wx && typeof wx.getBatteryInfoSync === 'function') return ok(Number(wx.getBatteryInfoSync().level))
    if (wx && typeof wx.getBatteryInfo === 'function') {
      wx.getBatteryInfo({
        success: function (b: any) {
          ok(Number(b.level))
        },
        fail: function () {
          done(null)
        },
      })
      return
    }
  } catch (e) {
    console.log(`[live] battery: ${describe(e)}`)
  }
  done(null)
}
