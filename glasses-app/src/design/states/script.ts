// Design states: Your script (#/talk/:id/script), from What it learned's Script row, Settings' "See your
// script" link or the pitch's ⋯ menu. Every line the lens will show, one per point: one at a time on the
// lens (the main view), all of them by slide, editing a line, a line that sounds written, a pending edit,
// and an older service that sends no lines yet. Each is a DesignState (../types.ts) over the base world.
import type { DesignState } from '../types'
import { click, typeInto, waitFor } from '../helpers'
import { CAMPUS, correction, type ApiWorld } from '../world'

const P = `#/talk/${CAMPUS}`
const ROUTE = `${P}/script?back=${encodeURIComponent(`${P}/outline`)}`
type Edit = (w: ApiWorld) => void
const using = (...edits: Edit[]) => (w: ApiWorld) => {
  for (const e of edits) e(w)
}

/** Campus Crate's lines, as a speaker would say them: written from the slides, two from Maya's script, one
 *  built from the outline. */
const LINES: Record<string, [string, 'written' | 'script' | 'outline' | 'yours']> = {
  'pt-errands': ['Most of us lose three hours a week just running errands.', 'written'],
  'pt-nocar': ['And 68% of first-years don’t even have a car.', 'written'],
  'pt-darkstore': ['So we put a small store right on campus, and students deliver in 20 minutes.', 'script'],
  'pt-fee': ['It’s $1.99 a delivery, and there’s no minimum.', 'written'],
  'pt-orders': ['We’re doing 1,200 orders a week right now.', 'written'],
  'pt-signups': ['4,100 students signed up in ten weeks, and 41% came back within a week.', 'written'],
  'pt-unit': ['Every order makes us $4.10 after we pay the courier.', 'written'],
  'pt-breakeven': ['We break even at 2,000 orders a week.', 'written'],
  'pt-team': ['Maya ran ops at a delivery startup, and I built the courier app.', 'written'],
  'pt-raise': ['We’re raising $500K to open three more campuses by next fall.', 'script'],
  'pt-store2': ['Our second dark store opens in March.', 'outline'],
}

/** Every Campus Crate point gets its line (optionally one replaced). */
const withLines =
  (over: Record<string, [string, 'written' | 'script' | 'outline' | 'yours']> = {}): Edit =>
  w => {
    const lines = { ...LINES, ...over }
    for (const sec of w.prep[CAMPUS].prep?.sections ?? [])
      for (const pt of sec.points) {
        const l = lines[pt.point_id]
        if (l) [pt.line, pt.line_source] = l
      }
  }

/** Show the lens at line n (1-based) by pressing Next. */
const atLine = (n: number) => async (d: Document) => {
  for (let i = 1; i < n; i++) await click(d, '.sc-nav button', 'Next')
}

export const states: DesignState[] = [
  {
    id: 'script-one-at-a-time',
    group: 'deck-learned',
    title: 'Your script · one line at a time',
    route: ROUTE,
    api: using(withLines()),
    after: atLine(5),
    note: 'The lens as the glasses draw the steady line: the line font over up to two rows. Previous, Next or a swipe; the green button reads it aloud.',
  },
  {
    id: 'script-all-lines',
    group: 'deck-learned',
    title: 'Your script · all lines',
    route: ROUTE,
    api: using(withLines()),
    after: async d => void (await click(d, '.sc-seg button', 'All lines')),
    note: 'Every line, by slide, each with where it came from. Tap a line to see it on the lens.',
  },
  {
    id: 'script-editing',
    group: 'deck-learned',
    title: 'Your script · editing a line',
    route: ROUTE,
    api: using(withLines()),
    after: async d => {
      await atLine(5)(d)
      await click(d, '.sc-actions button', 'Edit')
      await typeInto(d, 'textarea.sc-input', 'Right now we do about 1,200 orders a week.')
    },
    note: 'The lens follows the typing. 90 characters at most; Save sends it as the point’s correction.',
  },
  {
    id: 'script-sounds-written',
    group: 'deck-learned',
    title: 'Your script · a line that sounds written',
    route: ROUTE,
    api: using(withLines({ 'pt-darkstore': ['We leverage student couriers to deliver a seamless experience.', 'written'] })),
    after: atLine(3),
    note: 'The same check the service runs on the lines it writes: words like “leverage”, dashes, semicolons, colons, over 16 words, the same opener again.',
  },
  {
    id: 'script-edit-saved',
    group: 'deck-learned',
    title: 'Your script · your edit, sending',
    route: ROUTE,
    api: using(withLines(), w => {
      w.prep[CAMPUS].corrections = [correction({ correction_id: 'cr-line', conflict_id: null, point_id: 'pt-orders', resolution: 'custom_value', value: 'Right now we do about 1,200 orders a week.', version: 1, status: 'sent' })]
    }),
    after: atLine(5),
    note: 'The speaker’s line wins at once; the pill says when the glasses have it.',
  },
  {
    id: 'script-edit-back',
    group: 'deck-learned',
    title: 'Your script · back to the written line',
    route: ROUTE,
    api: using(withLines({ 'pt-orders': ['Right now we do about 1,200 orders a week.', 'yours'] }), w => {
      w.prep[CAMPUS].corrections = [correction({ correction_id: 'cr-line', conflict_id: null, point_id: 'pt-orders', resolution: 'custom_value', value: 'Right now we do about 1,200 orders a week.', version: 1, status: 'in_use' })]
    }),
    after: async d => {
      await atLine(5)(d)
      await click(d, '.sc-actions button', 'Edit')
    },
    note: 'Editing their own line: “Back to written line” sends the service’s undo (a later decision on the point), and the written line shows again.',
  },
  {
    id: 'script-no-lines-yet',
    group: 'deck-learned',
    title: 'Your script · older service (no lines)',
    route: ROUTE,
    after: async d => {
      await waitFor(d, '.sc-lens')
    },
    note: 'A service from before lines: each point’s summary stands in, with a note.',
  },
]
