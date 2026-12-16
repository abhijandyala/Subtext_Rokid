// Design states: Start. Each is a DesignState (../types.ts) over the base world (../world.ts).
// The Start tab in rehearse (Rokid) mode is glasses-start.ts: it asks GET /glasses every 2 s and draws one
// of glasses-state.ts startState()'s kinds. Ordered the way a user meets them: the screen opening, the
// happy path, pressing Start, then the ways it can't start.
import type { MockReply } from '../world'
import type { DesignState } from '../types'
import { click, fakeSession, waitFor } from '../helpers'
import { CAMPUS, ORDERS_CONFLICT, campusPrep, correction, cueServerOffline, glassesReady, glassesRunning, notConnected, settingsDoc } from '../world'

const ROUTE = `#/talk/${CAMPUS}/start`

/** Campus Crate with its one conflict settled (slide 4's 1,200 a week), so Start shows no warning. */
const settledPrep = () => {
  const decision = correction()
  return campusPrep({ unresolved: 0, conflicts: [{ ...structuredClone(ORDERS_CONFLICT), version: 2, decision }], corrections: [decision] })
}

/** POST /talks/:id/glasses/start answers `reply` (a refusal, or never). */
const startReplies = (reply: MockReply) => ({ method: 'POST', path: '/talks/:id/glasses/start', reply })

/** Once the settings line is in, press "Start on the glasses" (then, if given, wait for the message). */
const pressStart = (expect?: string) => async (d: Document) => {
  await waitFor(d, '.ph-start-meta', 'Settings:')
  await click(d, 'button.ph-orb')
  if (expect) await waitFor(d, '.ph-start-msg', expect)
}

export const states: DesignState[] = [
  // ── opening the tab ──
  {
    id: 'start-looking',
    group: 'start',
    title: 'Looking for the glasses',
    route: ROUTE,
    note: 'The first moment: GET /glasses hasn’t answered yet (here it never does).',
    api: w => {
      w.prep[CAMPUS] = settledPrep()
      w.routes.push({ method: 'GET', path: '/glasses', reply: 'hang' })
    },
  },
  {
    id: 'start-not-connected',
    group: 'start',
    title: 'Glasses not connected',
    route: ROUTE,
    note: 'Cue server up, no glasses yet. Polls every 2 s.',
    api: w => {
      w.prep[CAMPUS] = settledPrep()
      w.glasses = notConnected()
    },
  },
  // ── ready ──
  {
    id: 'start-ready',
    group: 'start',
    title: 'Glasses ready',
    route: ROUTE,
    note: 'Connected at 78 %, Standard settings, every fact settled.',
    api: w => {
      w.prep[CAMPUS] = settledPrep()
    },
  },
  {
    id: 'start-ready-custom-locked',
    group: 'start',
    title: 'Ready · settings changed and locked',
    route: ROUTE,
    note: 'Coach with larger text and no auto-hide, locked for pitch day.',
    api: w => {
      w.prep[CAMPUS] = settledPrep()
      w.settings[CAMPUS] = settingsDoc('coach', true, s => {
        s.lens.text_size = 'large'
        s.lens.auto_hide_s = 0
        s.locked = true
      })
    },
  },
  {
    id: 'start-ready-old-build',
    group: 'start',
    title: 'Ready · old glasses build',
    route: ROUTE,
    note: 'The agent doesn’t support lens settings.',
    api: w => {
      w.prep[CAMPUS] = settledPrep()
      w.glasses = glassesReady({ agent_version: 'rokid-0.9.4', settings_support: false, battery: 64 })
    },
  },
  {
    id: 'start-unsettled-facts',
    group: 'start',
    title: 'Ready · a fact unsettled',
    route: ROUTE,
    note: 'The deck says 1,200 orders a week (slide 4) and 1,000+ (slide 7).',
  },
  {
    id: 'start-no-points',
    group: 'start',
    title: 'Ready · no points, no time limit',
    route: '#/talk/talk-greengrid/start',
    note: 'GreenGrid: just made, no deck, no time limit, one presenter.',
    api: w => {
      w.talks = w.talks.map(t => (t.talk_id === 'talk-greengrid' ? { ...t, time_limit_s: null } : t))
    },
  },
  // ── pressing Start ──
  {
    id: 'start-starting',
    group: 'start',
    title: 'Starting…',
    route: ROUTE,
    note: 'Start pressed; the laptop hasn’t answered (here it never does).',
    api: w => {
      w.prep[CAMPUS] = settledPrep()
      w.routes.push(startReplies('hang'))
    },
    after: pressStart(),
  },
  {
    id: 'start-refused-no-glasses',
    group: 'start',
    title: 'Start refused · glasses dropped',
    route: ROUTE,
    note: 'POST /glasses/start → 409 no_glasses (they left between the poll and the press).',
    api: w => {
      w.prep[CAMPUS] = settledPrep()
      w.routes.push(startReplies({ status: 409, body: { error: 'The glasses aren’t connected', code: 'no_glasses' } }))
    },
    after: pressStart('aren’t connected'),
  },
  {
    id: 'start-refused-busy',
    group: 'start',
    title: 'Start refused · already running',
    route: ROUTE,
    note: 'POST /glasses/start → 409 busy.',
    api: w => {
      w.prep[CAMPUS] = settledPrep()
      w.routes.push(startReplies({ status: 409, body: { error: 'A pitch is running', code: 'busy' } }))
    },
    after: pressStart('already running'),
  },
  {
    id: 'start-refused-offline',
    group: 'start',
    title: 'Start refused · cue server down',
    route: ROUTE,
    note: 'POST /glasses/start → 503 offline.',
    api: w => {
      w.prep[CAMPUS] = settledPrep()
      w.routes.push(startReplies({ status: 503, body: { error: 'Cue server unreachable', code: 'offline' } }))
    },
    after: pressStart('Cue server unreachable'),
  },
  // ── something already running ──
  {
    id: 'start-running',
    group: 'start',
    title: 'This pitch is live',
    route: ROUTE,
    note: 'Campus Crate is running on the glasses (starting and ending look the same).',
    api: w => {
      w.prep[CAMPUS] = settledPrep()
      w.glasses = glassesRunning('live')
    },
  },
  {
    id: 'start-busy',
    group: 'start',
    title: 'Another pitch is running',
    route: ROUTE,
    note: 'Robotics club is live on the glasses.',
    api: w => {
      w.prep[CAMPUS] = settledPrep()
      w.glasses = glassesRunning('live', 'talk-club')
    },
  },
  {
    id: 'start-rehearsal-running',
    group: 'start',
    title: 'Rehearsal running on this device',
    route: ROUTE,
    note: 'This phone’s own rehearsal is on; Start doesn’t ask the glasses.',
    api: w => {
      w.prep[CAMPUS] = settledPrep()
    },
    opts: { session: fakeSession({ running: true }) },
  },
  // ── can't start ──
  {
    id: 'start-server-offline',
    group: 'start',
    title: 'Cue server unreachable',
    route: ROUTE,
    note: 'The laptop can’t reach speech-service.',
    api: w => {
      w.prep[CAMPUS] = settledPrep()
      w.glasses = cueServerOffline('offline')
    },
  },
  {
    id: 'start-server-not-configured',
    group: 'start',
    title: 'No cue server set',
    route: ROUTE,
    note: 'notes-service has no NOTES_PREP_URL.',
    api: w => {
      w.prep[CAMPUS] = settledPrep()
      w.glasses = cueServerOffline('off')
    },
  },
  {
    id: 'start-laptop-offline',
    group: 'start',
    title: 'Can’t reach the laptop',
    route: ROUTE,
    note: 'GET /glasses fails; the pitch itself loaded.',
    api: w => {
      w.prep[CAMPUS] = settledPrep()
      w.routes.push({ method: 'GET', path: '/glasses', reply: 'offline' })
    },
  },
]
