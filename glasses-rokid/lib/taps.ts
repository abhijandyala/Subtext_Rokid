// Temple input for the cue page: hide and recall, as on the Even G2 app.
//
// Rokid's temple gestures on the real glasses (self-test 1.0.4, Dec 16, 2026; read from the
// server log, docs/rokid/step6-selftest.md): every gesture sends GlobalHook first, then
//   - a tap sends Enter;
//   - a swipe forward ArrowRight + ArrowDown, a swipe back ArrowLeft + ArrowUp (lib/swipe.ts);
//   - a double tap a second GlobalHook, then Backspace, and Rokid closes Subtext on it even with
//     preventDefault() on key-down and key-up. The page can't keep the double tap.
//
// Behaviour, from glasses-app/src/session/model.ts as described in
// docs/rokid/step2-lens-spec.md, with Abhi's decisions, moved off the double tap:
//   - Tap (Enter), during a pitch: hide the line in focus, the AI cue first, then the teammate
//     note, one line per tap (G2 dismiss(), decision 3). Before Start and after End a tap does
//     nothing, but is still consumed.
//   - Swipe back, during a pitch: bring back the most recently hidden line (G2 recall(), which
//     the G2 app puts on its double tap). With nothing to recall it reports 'nothing-to-recall'
//     so the page can flash the status line (review decision 3). The page calls recall() once
//     per swipe; lib/swipe.ts turns the arrows into swipes.
//   - Double tap (Backspace): Rokid's back, always. Not consumed: Subtext closes, and closing
//     ends the pitch (session_end from onUnload). G2's undo of a tap that was half of a double
//     tap is gone too: a swipe sends no Enter, so there is nothing to undo.
//   - GlobalHook: swallowed, changes nothing (it comes before every gesture).
//   - The same key twice within 100 ms is a firmware repeat: ignored (G2 adapter).
import { focusOf } from './lines.ts'
import type { Hidden } from './lines.ts'
import type { DemoPhase } from './demo.ts'
import type { LensView } from './view.ts'

export const DUPLICATE_MS = 100

export type LineKey = 'cue' | 'mate'

export interface TapState {
  hidden: Hidden
  /** Hidden lines, oldest first: recall takes the last one. */
  stack: LineKey[]
  /** The last key seen and when, to drop firmware repeats. */
  lastKey: { code: string; at: number } | null
}

export type TapAction = 'hide-cue' | 'hide-mate' | 'recall-cue' | 'recall-mate' | 'nothing-to-recall' | 'none'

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

export const initialTaps = (): TapState => ({ hidden: { cue: false, mate: false }, stack: [], lastKey: null })

const withHidden = (state: TapState, line: LineKey, value: boolean): Hidden => ({ ...state.hidden, [line]: value })

/** Enter (a tap) and GlobalHook. Every other key, Backspace included, is not a tap. */
export function onKey(state: TapState, code: string, now: number, ctx: TapContext): TapResult {
  if (code !== 'Enter' && code !== 'GlobalHook') return { state, action: 'none', consumed: false }
  if (code === 'GlobalHook') return { state, action: 'none', consumed: true }

  // A firmware repeat of the same key: drop it, but keep it from Rokid too.
  const prev = state.lastKey
  if (prev && prev.code === code && now - prev.at < DUPLICATE_MS) return { state, action: 'none', consumed: true }
  const seen: TapState = { ...state, lastKey: { code, at: now } }

  // Consumed in every phase, so Rokid's navigation mode never starts on our page.
  if (ctx.phase !== 'live') return { state: seen, action: 'none', consumed: true }
  const line = focusOf(ctx.view, state.hidden)
  if (line === null) return { state: seen, action: 'none', consumed: true }
  return {
    state: { ...seen, hidden: withHidden(state, line, true), stack: [...state.stack.filter(l => l !== line), line] },
    action: line === 'cue' ? 'hide-cue' : 'hide-mate',
    consumed: true,
  }
}

/** A swipe back, once per swipe: bring back the most recently hidden line that is still hidden.
 *  Before Start and after End it does nothing and is left to the page (lib/end-swipe.ts). */
export function recall(state: TapState, ctx: TapContext): TapResult {
  if (ctx.phase !== 'live') return { state, action: 'none', consumed: false }
  const line = state.stack[state.stack.length - 1]
  if (line === undefined) return { state, action: 'nothing-to-recall', consumed: true }
  return {
    state: { ...state, hidden: withHidden(state, line, false), stack: state.stack.slice(0, -1) },
    action: line === 'cue' ? 'recall-cue' : 'recall-mate',
    consumed: true,
  }
}

// ---- The phone's Hide and Show (lens_action) ---------------------------------------------------

/** The phone's Hide: what a temple tap would hide, without a key (no repeat bookkeeping). The
 *  caller only sends it during a pitch. */
export function hideFocus(state: TapState, view: LensView): TapResult {
  const line = focusOf(view, state.hidden)
  if (line === null) return { state, action: 'none', consumed: true }
  return {
    state: { ...state, hidden: withHidden(state, line, true), stack: [...state.stack.filter(l => l !== line), line] },
    action: line === 'cue' ? 'hide-cue' : 'hide-mate',
    consumed: true,
  }
}

/** The phone's Show: bring back the cue if a tap hid it, otherwise the last hidden line. */
export function showHidden(state: TapState): TapResult {
  const line: LineKey | undefined = state.hidden.cue ? 'cue' : state.stack[state.stack.length - 1]
  if (line === undefined) return { state, action: 'nothing-to-recall', consumed: true }
  return {
    state: { ...state, hidden: withHidden(state, line, false), stack: state.stack.filter(l => l !== line) },
    action: line === 'cue' ? 'recall-cue' : 'recall-mate',
    consumed: true,
  }
}
