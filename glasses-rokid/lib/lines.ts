// LensView → the lines the cue page draws, top to bottom: label, cue,
// teammate, status. Pure, so it can be tested without the Ink renderer.
//
// The rules follow the G2 renderer (glasses-app/src/lens/renderer.ts and
// layout.ts), mapped to Rokid's one-colour lens: G2 brightness 2/3/4 becomes
// opacity 40/60/100 % of #40ff5e (docs/rokid/aiui-notes.md, Q3 Colours;
// docs/rokid/step2-lens-spec.md, Part 2 Look). Every line is fitted to the
// 456 px lens line by lib/fit.ts, which keeps numbers, negations and qualifiers.
import { FONTS, LINE_WIDTH, fitLine, measure, wrapRows } from './fit.ts'
import type { FitKind, FontSet, LensFont } from './fit.ts'
import type { LensView } from './view.ts'

/** cue2: the steady next line's second row. */
/** next (Dec 19): the steady next line kept under a cue (an answer, a check), one dim row. */
export type LineRole = 'label' | 'cue' | 'cue2' | 'cue3' | 'cue4' | 'next' | 'next2' | 'mate' | 'status' | 'status2'

/** Opacity steps of #40ff5e. Rokid keeps visible content at 40 % or more. */
export type Opacity = 100 | 60 | 40

export interface LensLine {
  role: LineRole
  /** The line as drawn, fitted to the lens, e.g. "Adhvik · Mention the pilot". */
  text: string
  /** The text before fitting. Equal to `text` when it already fit. */
  full: string
  opacity: Opacity
  /** CHECK cue: drawn with Rokid's highlight card (2 px outline, 8 % fill). */
  check: boolean
  /** Status that needs attention ("Time up …", "Mic disconnected"): bold. */
  bold: boolean
  /** The steady next line (a row of it): drawn in the line font, not the cue's monospace. */
  steady?: boolean
  /** The big status (a row of it): `hero` for the title, `heroSub` for the line under it. */
  hero?: 'hero' | 'heroSub'
  /** Hidden by a tap. The page keeps the line out of view but recall can bring it back. */
  hidden: boolean
  /** Status line only: "1 hidden" / "2 hidden" while a tap has hidden lines (review decision 2). */
  marker?: string
  /** Teammate line only: the sender (drawn at 60 %) and the note itself, as fitted. */
  sender?: string
  body?: string
}

/** Which content lines the wearer has hidden with a tap. */
export interface Hidden {
  cue: boolean
  mate: boolean
}

export const NOTHING_HIDDEN: Hidden = { cue: false, mate: false }

const SEP = ' · '
/** The CHECK highlight card takes 2 px of border and 8 px of padding on each
 *  side (pages/cue/index.ink, .check), so its text has less room. */
export const CHECK_INSET = 2 * (2 + 8)
const NO_FIGURE = /·\s*no figure in materials$/i
/** Statuses drawn bold: time is up or over ("Time up", "Time's up · wrap up", "Over 0:30 · wrap up",
 *  Dec 19), and a dead mic. */
const ATTENTION = /^(Time up\b|Time['’]s up\b|Over \d+:\d\d\b|Mic disconnected$)/

const present = (s: string | null): s is string => s !== null && s.trim() !== ''

/** Words that make a label long without helping a glance (from G2 fit.ts's abbreviations). */
const LABEL_WORDS: Array<[RegExp, string]> = [
  [/\bSPEAKER NOTES\b/g, 'NOTES'],
  [/\bPARAGRAPH\b/g, 'PARA'],
]

/** A label is always "KIND · REF" (review decision 1): the first two segments,
 *  with long words shortened. "SCRIPT · PARAGRAPH 6 · REVISED BY …" → "SCRIPT · PARA 6". */
export function compactLabel(label: string): string {
  let out = label
    .split(SEP)
    .map(s => s.trim())
    .filter(Boolean)
    .slice(0, 2)
    .join(SEP)
  for (const [re, rep] of LABEL_WORDS) out = out.replace(re, rep)
  return out
}

export interface LineOptions {
  /** Draw the status line at full brightness for a moment: a swipe back with
   *  nothing to bring back still shows it was felt (review decision 3). */
  flash?: boolean
  /** The fonts for the wearer's text size (lib/lens-settings.ts); lines are fitted to them. */
  fonts?: FontSet
  /** Brighter for bright rooms: the faint steps go up one, 40 → 60 and 60 → 100. */
  bright?: boolean
}

/** One opacity step up, for the "bright" setting. */
export function brighter(o: Opacity): Opacity {
  return o === 40 ? 60 : 100
}

/** The line a single tap would hide next: the view's focus if it is showing,
 *  otherwise the other content line, otherwise nothing (G2: the AI cue first,
 *  then the teammate line). */
export function focusOf(view: LensView, hidden: Hidden = NOTHING_HIDDEN): 'cue' | 'mate' | null {
  const cueShown = present(view.cue) && !hidden.cue
  const mateShown = view.mate !== null && !hidden.mate
  if (view.focus === 'mate' && mateShown) return 'mate'
  if (cueShown) return 'cue'
  if (mateShown) return 'mate'
  return null
}

/** The status text as drawn: "SIM · Listening", or "SIM" alone (G2 renderer.ts). */
export function statusText(view: LensView): string | null {
  const status = present(view.status) ? view.status : null
  if (!view.sim) return status
  return status ? `SIM${SEP}${status}` : 'SIM'
}

export function lensLines(view: LensView, hidden: Hidden = NOTHING_HIDDEN, opts: LineOptions = {}): LensLine[] {
  const fonts = opts.fonts ?? FONTS
  const op = (o: Opacity): Opacity => (opts.bright ? brighter(o) : o)
  const lines: LensLine[] = []
  const hasCue = present(view.cue)
  const hasMate = view.mate !== null && (present(view.mate.sender) || present(view.mate.text))
  const cueShown = hasCue && !hidden.cue
  const mateShown = hasMate && !hidden.mate
  // G2: when the cue and the teammate line are both showing and focus is on
  // the teammate, the two swap brightness to show what the next tap hides.
  const mateFocused = cueShown && mateShown && focusOf(view, hidden) === 'mate'

  if (present(view.label)) {
    // The label belongs to the cue: it hides with it. A label with no cue stays.
    lines.push(line('label', compactLabel(view.label), 'label', fonts.label, op(60), { hidden: hasCue && hidden.cue }))
  }
  if (hasCue && view.steady) {
    // The steady next line: the wearer's words in a readable sans-serif, over up to two rows.
    // Dec 19: up to four rows, so a whole sentence fits at every text size (two cut them at XL).
    const rows = wrapRows(view.cue!, fonts.line, 4)
    const roles: LineRole[] = ['cue', 'cue2', 'cue3', 'cue4']
    rows.forEach((text, i) => {
      lines.push({ role: roles[i], text, full: view.cue!, opacity: 100, check: false, bold: false, hidden: hidden.cue, steady: true })
    })
  } else if (hasCue) {
    const check = present(view.label) && /^CHECK\b/.test(view.label)
    // An honest "no figure" answer must not read as a number (spec, Part 2).
    const dim = mateFocused || NO_FIGURE.test(view.cue!)
    // A script sentence is cut at a word with "…" like a note, never compressed: they are the wearer's words.
    lines.push(line('cue', view.cue!, view.script ? 'script' : 'cue', fonts.cue, dim ? op(60) : 100, { check, hidden: hidden.cue, width: check ? LINE_WIDTH - CHECK_INSET : undefined }))
  }
  if (view.below && view.below.trim()) {
    // Dec 19: an answer or a check came up; your next line stays under it, one dim row.
    wrapRows(view.below!, fonts.line, 2).forEach((row, i) => {
      lines.push({ role: i === 0 ? 'next' : 'next2', text: row, full: view.below!, opacity: op(60), check: false, bold: false, hidden: false, steady: true })
    })
  }
  if (hasMate) {
    const { sender, text } = view.mate!
    const mate = line('mate', `${sender}${SEP}${text}`, 'note', fonts.mate, mateFocused ? 100 : op(60), { hidden: hidden.mate, keepPrefix: `${sender}${SEP}` })
    // The sender may have been shortened ("Alexandria-Cath. · …"): split the fitted text.
    const at = mate.text.indexOf(SEP)
    lines.push({ ...mate, sender: at < 0 ? sender : mate.text.slice(0, at), body: at < 0 ? mate.text : mate.text.slice(at + SEP.length) })
  }
  const status = statusText(view)
  if (view.hero && status !== null) {
    // Big status: "Ready · start on your phone" → "Ready" big, "Start on your phone" under it.
    const at = status.indexOf(SEP)
    const title = at < 0 ? status : status.slice(0, at)
    const rest = at < 0 ? '' : status.slice(at + SEP.length)
    const sub = rest ? rest[0].toUpperCase() + rest.slice(1) : ''
    const big = (role: LineRole, text: string, hero: 'hero' | 'heroSub', opacity: Opacity): LensLine =>
      ({ role, text, full: status, opacity, check: false, bold: false, hidden: false, hero })
    if (sub) {
      lines.push(big('status', fitLine(title, 'status', fonts.hero).text, 'hero', 100))
      lines.push(big('status2', fitLine(sub, 'status', fonts.line).text, 'heroSub', op(60)))
    } else {
      // One message with no " · ": over up to two big rows ("Subtext is open on / another device").
      wrapRows(title, fonts.hero, 2).forEach((t, i) => lines.push(big(i === 0 ? 'status' : 'status2', t, 'hero', 100)))
    }
    return lines
  }
  const hiddenCount = (hasCue && hidden.cue ? 1 : 0) + (hasMate && hidden.mate ? 1 : 0)
  const marker = hiddenCount > 0 ? `${hiddenCount} hidden` : ''
  if (status !== null || marker) {
    const bold = ATTENTION.test(view.status ?? '')
    const font = bold ? fonts.statusBold : fonts.status
    // The marker sits after the status and is never cut: the status gets the rest of the line.
    const width = marker ? LINE_WIDTH - measure(`${SEP}${marker}`, fonts.status) : undefined
    const base = status !== null ? line('status', status, 'status', font, op(bold ? 60 : 40), { bold, width, keepPrefix: view.sim && status !== 'SIM' ? `SIM${SEP}` : undefined }) : line('status', '', 'status', font, op(40))
    const withMarker = marker ? { marker: status !== null ? `${SEP}${marker}` : marker } : {}
    lines.push({ ...base, opacity: opts.flash ? 100 : base.opacity, ...withMarker })
  }
  return lines
}

function line(
  role: LineRole,
  full: string,
  kind: FitKind,
  font: LensFont,
  opacity: Opacity,
  opts: { check?: boolean; bold?: boolean; hidden?: boolean; keepPrefix?: string; width?: number } = {},
): LensLine {
  const text = fitLine(full, kind, font, { keepPrefix: opts.keepPrefix, width: opts.width }).text
  return { role, text, full, opacity, check: opts.check ?? false, bold: opts.bold ?? false, hidden: opts.hidden ?? false }
}

/** One row as the cue page renders it with ink:for (pages/cue/index.ink). */
export interface PageRow {
  /** ink:key: one row per role, so the role is unique. */
  key: LineRole
  /** CSS classes: role, opacity step, and check / bold when set. */
  cls: string
  text: string
  /** Teammate row only: drawn as sender (60 %) + " · " + body. */
  mate: boolean
  /** Status row only: the hidden marker, drawn dim after the status text. */
  marker: string
  sender: string
  body: string
  /** Font-size class for every text in the row, e.g. "px24" (the page declares one per size). */
  size: string
  /** Opacity classes of the parts with a fixed step: the sender (60 %) and the marker (40 %). */
  whoCls: string
  markerCls: string
}

const SIZE_FONT: Record<LineRole, 'label' | 'cue' | 'mate' | 'status'> = { label: 'label', cue: 'cue', cue2: 'cue', cue3: 'cue', cue4: 'cue', next: 'cue', next2: 'cue', mate: 'mate', status: 'status', status2: 'status' }

/** The rows the page draws: hidden lines are left out, the order is kept. Pass the same
 *  fonts and brightness as to lensLines(). */
export function pageRows(lines: LensLine[], fonts: FontSet = FONTS, bright = false): PageRow[] {
  return lines
    .filter(l => !l.hidden)
    .map(l => ({
      key: l.role,
      cls: [l.hero ?? (l.steady ? 'steady' : l.role), `op-${l.opacity}`, l.check ? 'check' : '', l.bold ? 'bold' : ''].filter(Boolean).join(' '),
      text: l.text,
      mate: l.role === 'mate',
      marker: l.marker ?? '',
      sender: l.sender ?? '',
      body: l.body ?? '',
      size: `px${l.hero === 'hero' ? fonts.hero.px : l.steady || l.hero === 'heroSub' ? fonts.line.px : fonts[SIZE_FONT[l.role]].px}`,
      whoCls: `op-${bright ? brighter(60) : 60}`,
      markerCls: `op-${bright ? brighter(40) : 40}`,
    }))
}
