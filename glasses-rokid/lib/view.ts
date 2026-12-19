// What the lens should show, independent of how it is drawn.
//
// Copied from the Even G2 app, because an AIUI agent can't import files from
// outside its own folder. Keep it in step with:
//   - glasses-app/src/lens/view.ts      (LensView, TeammateLine, EMPTY_VIEW)
//   - glasses-app/src/session/derive.ts (STATUS)
// See docs/rokid/step2-lens-spec.md.

export interface TeammateLine {
  sender: string
  text: string
}

export interface LensView {
  /** Source or kind of the main cue, e.g. "DECK · SLIDE 4". */
  label: string | null
  /** The fact, e.g. "First customer · 48 hours". */
  cue: string | null
  /** Teammate note, rendered "Sender · text". */
  mate: TeammateLine | null
  /** Timing advice or capture/network state, e.g. "20 s left · move to ask". */
  status: string | null
  /** Which content line a single tap would hide. */
  focus: 'cue' | 'mate' | null
  /** Cues come from a simulated service: prefix the status line with "SIM". */
  sim: boolean
  /** Rokid only (Dec 19): the steady next line (settings cues.next_line 'always'). shapeView puts it in
   *  the cue's place whenever no cue is up or the cue was auto-hidden; a cue takes its place again. */
  under?: SteadyLine | null
  /** The cue line is the wearer's own script sentence: fitted like a note (cut at a word, with "…"),
   *  never compressed or reworded. */
  script?: boolean
  /** The cue's place holds the steady next line, not a cue: drawn in the readable line font over
   *  up to two rows (lib/lines.ts). */
  steady?: boolean
  /** Dec 19: the steady next line while a cue holds the cue's place, drawn as one dim row under it
   *  (shapeView sets it), so an answer never takes your place in the talk away. */
  below?: string | null
  /** Draw the status big ("Ready" / "Start on your phone"): outside a pitch and for a moment after
   *  Start, when it is the only thing on the lens and the wearer is looking for it. */
  hero?: boolean
}

export interface SteadyLine {
  /** Changes with the point: a tap hides the line until it changes. */
  id: string
  label: string
  cue: string
  script: boolean
}

export const EMPTY_VIEW: LensView = { label: null, cue: null, mate: null, status: null, focus: null, sim: false }

export const STATUS = {
  ready: 'Ready',
  connecting: 'Connecting',
  offline: 'Service offline',
  listening: 'Listening',
  ended: 'Ended · review on phone',
  micLost: 'Mic disconnected',
  reconnecting: 'Reconnecting',
  cuesDown: 'Cues offline',
  cuesDegraded: 'Cues limited',
} as const
