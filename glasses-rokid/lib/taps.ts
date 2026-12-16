// Temple input for the cue page: hide and recall, as on the Even G2 app.
//
// Rokid's temple gestures (AIUI Studio simulator, Dec 4, 2026): every gesture
// sends GlobalHook first, then a tap sends Enter, a double tap Backspace
// (Rokid's "back", which closes the agent unless we preventDefault), and the
// swipes ArrowDown / ArrowUp (lib/nav.ts handles those).
//
// Behaviour, from glasses-app/src/session/model.ts and input/adapter.ts as
// described in docs/rokid/step2-lens-spec.md, with Abhi's decisions:
//   - Tap (Enter), during a pitch: hide the line in focus, the AI cue first,
//     then the teammate note, one line per tap (G2 dismiss(), decision 3).
//     Before Start and after End a tap does nothing.
//   - Double tap (Backspace), during a pitch: bring back the most recently
//     hidden line (G2 recall()). If a tap landed within 350 ms before it, that
//     tap was probably half of the double tap: undo it first (G2 adapter's
//     rollbackTap + undoLastDismiss), then recall. With nothing to recall it
//     reports 'nothing-to-recall' so the page can flash the status line (review
//     decision 3). It never closes Subtext mid-pitch (decision 2).
//   - Double tap before Start or after End: left to Rokid's back, which closes
//     Subtext, as G2 opens its exit dialog then (glasses-app/src/session/exit.ts;
//     review decision 4).
//   - GlobalHook: swallowed, changes nothing (it comes before every gesture).
//   - The same key twice within 100 ms is a firmware repeat: ignored (G2 adapter).
//
// Changes from the hello-lens version: one tap no longer hides the whole
// block, and two quick Enters no longer mean "show". If real glasses send a
// double tap as two Enters instead of Backspace, revisit this on the device.
import { focusOf } from './lines.ts'
import type { Hidden } from './lines.ts'
import type { DemoPhase } from './demo.ts'
import type { LensView } from './view.ts'

export const DOUBLE_AFTER_TAP_MS = 350
export const DUPLICATE_MS = 100

export type LineKey = 'cue' | 'mate'

export interface TapState {
  hidden: Hidden
  /** Hidden lines, oldest first: recall takes the last one. */
  stack: LineKey[]
  /** The line the last tap hid and when, so a double tap right after can undo it. */
  lastTap: { line: LineKey; at: number } | null
  /** The last key seen and when, to drop firmware repeats. */
  lastKey: { code: string; at: number } | null
}

export type TapAction = 'hide-cue' | 'hide-mate' | 'recall-cue' | 'recall-mate' | 'undo-and-recall' | 'nothing-to-recall' | 'none'

export interface TapContext {
  view: LensView
  phase: DemoPhase
}

export interface TapResult {
  state: TapState
  action: TapAction
  /** The page should call preventDefault(). */
  consumed: boolean
}

export const initialTaps = (): TapState => ({ hidden: { cue: false, mate: false }, stack: [], lastTap: null, lastKey: null })

const withHidden = (state: TapState, line: LineKey, value: boolean): Hidden => ({ ...state.hidden, [line]: value })

export function onKey(state: TapState, code: string, now: number, ctx: TapContext): TapResult {
  if (code !== 'Enter' && code !== 'Backspace' && code !== 'GlobalHook') return { state, action: 'none', consumed: false }
  if (code === 'GlobalHook') return { state, action: 'none', consumed: true }

  // A firmware repeat of the same key: drop it, but keep it from Rokid too.
  const prev = state.lastKey
  if (prev && prev.code === code && now - prev.at < DUPLICATE_MS) return { state, action: 'none', consumed: true }
  const seen: TapState = { ...state, lastKey: { code, at: now } }

  if (code === 'Enter') {
    // Consumed in every phase, so Rokid's navigation mode never starts on our page.
    if (ctx.phase !== 'live') return { state: seen, action: 'none', consumed: true }
    const line = focusOf(ctx.view, state.hidden)
    if (line === null) return { state: { ...seen, lastTap: null }, action: 'none', consumed: true }
    return {
      state: { ...seen, hidden: withHidden(state, line, true), stack: [...state.stack.filter(l => l !== line), line], lastTap: { line, at: now } },
      action: line === 'cue' ? 'hide-cue' : 'hide-mate',
      consumed: true,
    }
  }

  // Backspace: Rokid's double tap. Before Start and after End it's Rokid's back: Subtext closes.
  if (ctx.phase !== 'live') return { state: seen, action: 'none', consumed: false }

  let next: TapState = { ...seen, lastTap: null }
  let undid = false
  // The tap just before was half of this double tap: put its line back exactly as it was.
  const tap = state.lastTap
  if (tap && now - tap.at <= DOUBLE_AFTER_TAP_MS && state.hidden[tap.line]) {
    next = { ...next, hidden: withHidden(next, tap.line, false), stack: next.stack.filter(l => l !== tap.line) }
    undid = true
  }
  // Recall: the most recently hidden line that is still hidden.
  const line = next.stack[next.stack.length - 1]
  // Only the undo had anything to bring back: to the wearer that is a recall of that line.
  if (line === undefined) return { state: next, action: undid && tap ? (tap.line === 'cue' ? 'recall-cue' : 'recall-mate') : 'nothing-to-recall', consumed: true }
  next = { ...next, hidden: withHidden(next, line, false), stack: next.stack.slice(0, -1) }
  return { state: next, action: undid ? 'undo-and-recall' : line === 'cue' ? 'recall-cue' : 'recall-mate', consumed: true }
}

// ---- The phone's Hide and Show (lens_action) ---------------------------------------------------

/** The phone's Hide: what a temple tap would hide, without a key (no repeat or double-tap
 *  bookkeeping). The caller only sends it during a pitch. */
export function hideFocus(state: TapState, view: LensView): TapResult {
  const line = focusOf(view, state.hidden)
  if (line === null) return { state, action: 'none', consumed: true }
  return {
    state: { ...state, hidden: withHidden(state, line, true), stack: [...state.stack.filter(l => l !== line), line], lastTap: null },
    action: line === 'cue' ? 'hide-cue' : 'hide-mate',
    consumed: true,
  }
}

/** The phone's Show: bring back the cue if a tap hid it, otherwise the last hidden line. */
export function showHidden(state: TapState): TapResult {
  const line: LineKey | undefined = state.hidden.cue ? 'cue' : state.stack[state.stack.length - 1]
  if (line === undefined) return { state, action: 'nothing-to-recall', consumed: true }
  return {
    state: { ...state, hidden: withHidden(state, line, false), stack: state.stack.filter(l => l !== line), lastTap: null },
    action: line === 'cue' ? 'recall-cue' : 'recall-mate',
    consumed: true,
  }
}
