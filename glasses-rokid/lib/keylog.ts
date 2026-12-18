// Key log for the demo build on the glasses (LIVE.keyLog, `npm run live -- --keylog`): every temple
// key and what the cue page did with it goes to speech-service as a small message the server logs
// and rejects, like the self-test's probe (lib/selftest.ts SocketCheck.sendNote). No session starts,
// so nothing is transcribed and it costs nothing. Read it with the Railway log:
//   logs{service=speech-service message:"probe t="}
// Each line reads `[ws] rejected: unknown type "probe t=6.79 key up ArrowDown → swipe forward, frame 0 → 1"`.
import type { SocketEvents, WxSocket } from './rokid-io.ts'

/** Notes kept while the socket is down, oldest dropped first. */
export const KEYLOG_QUEUE = 60
/** Reconnect tries after the socket closes, RETRY_MS apart. */
export const KEYLOG_RETRIES = 5
export const KEYLOG_RETRY_MS = 2000

export type OpenSocket = (url: string, headers: Record<string, string>, on: SocketEvents) => WxSocket

export interface KeyLogOptions {
  server: string
  token: string
  open: OpenSocket
  setTimeout: (fn: () => void, ms: number) => unknown
}

/** One probe line: seconds since the page opened, the key event, and what the page did. */
export function keyNote(seconds: number, event: string, what: string): string {
  return `probe t=${seconds.toFixed(2)} ${event}${what ? ` → ${what}` : ''}`
}

export class KeyLog {
  opts: KeyLogOptions
  sock: WxSocket | null = null
  isOpen = false
  queue: string[] = []
  sent = 0
  retries = 0
  stopped = false

  constructor(opts: KeyLogOptions) {
    this.opts = opts
  }

  start() {
    if (this.stopped) return
    const url = `${this.opts.server.replace(/\/+$/, '')}/session`
    this.sock = this.opts.open(url, { Authorization: `Bearer ${this.opts.token}` }, {
      onOpen: () => {
        this.isOpen = true
        this.retries = 0
        const waiting = this.queue
        this.queue = []
        for (const note of waiting) this.write(note)
      },
      onMessage: () => {},
      onClose: () => {
        this.isOpen = false
        this.sock = null
        if (this.stopped || this.retries >= KEYLOG_RETRIES) return
        this.retries += 1
        this.opts.setTimeout(() => this.start(), KEYLOG_RETRY_MS)
      },
    })
  }

  /** Send a note now, or keep it until the socket opens. */
  note(note: string) {
    if (this.isOpen && this.sock) this.write(note)
    else this.queue = [...this.queue, note].slice(-KEYLOG_QUEUE)
  }

  write(note: string) {
    this.sent += 1
    try {
      ;(this.sock as WxSocket).send(JSON.stringify({ v: 0, msg_id: `keylog-${this.sent}`, type: note }))
    } catch {
      // A failed send is a lost line, never a broken page.
    }
  }

  stop() {
    this.stopped = true
    if (this.sock) this.sock.close()
    this.sock = null
    this.isOpen = false
  }
}
