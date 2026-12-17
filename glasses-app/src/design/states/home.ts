// Design states: Home & setup. Each is a DesignState (../types.ts) over the base world (../world.ts).
// In the order a speaker meets them: connect the phone, the empty home, New pitch, the pitches list with
// each glasses chip, header pills, errors, then Past pitches and the phone check.
import type { Health } from '../../phone/api'
import { SAMPLE_PITCH_TITLE } from '../../phone/new-talk'
import { click, fakeSession, sleep, typeInto, waitFor } from '../helpers'
import { SERVICE } from '../mock'
import type { DesignState } from '../types'
import {
  ago,
  CAMPUS,
  campusPrep,
  campusTalk,
  cueServerOffline,
  glassesRunning,
  notConnected,
  OLDER_SESSION,
  PAST_SESSION,
  RUN_SESSION,
  type ApiWorld,
} from '../world'

// ── helpers for this group ──────────────────────────────────────────────────

/** A setup link's query, appended after the frame's own `?state=` (frame.ts puts `route` right after
 *  location.search), so mountPhone's fromSetupLink reads it exactly as from `npm run phone-setup`'s link. */
const setupLink = (service: string, token: string, hash = '#/') => `&service=${encodeURIComponent(service)}&phone_token=${encodeURIComponent(token)}${hash}`

/** The header's /health with the assistant in another state. */
const health = (over: Partial<Health>) => (w: ApiWorld) => {
  w.health = { ...w.health!, ...over }
}

/** The sample pitch made from the home list ("Try the sample pitch"): ready, the same deck and points. */
const SAMPLE = 'talk-sample'
function withSamplePitch(w: ApiWorld) {
  w.talks.push(campusTalk({ talk_id: SAMPLE, title: SAMPLE_PITCH_TITLE, created_at: ago(8), time_limit_s: 120, section_budgets: undefined }))
  w.sources[SAMPLE] = w.sources[CAMPUS].map(s => ({ ...s, source_id: 'src-sample', name: 'Sample pitch deck · Campus Crate', updated_at: ago(8) }))
  w.prep[SAMPLE] = campusPrep({ conflicts: [], unresolved: 0 })
}

const NAME = 'input[placeholder="Your first name"]'
const STATUS = 'p[role="status"]'

// ── states ──────────────────────────────────────────────────────────────────

export const states: DesignState[] = [
  // Connecting the phone
  {
    id: 'home-setup-not-connected',
    group: 'home',
    title: 'Connect this phone',
    route: '#/setup',
    connection: null,
    note: 'No saved laptop: every route shows this. Header says Not set up.',
  },
  {
    id: 'home-setup-bad-link-address',
    group: 'home',
    title: 'Setup link · bad address',
    route: setupLink('http://example.com', 'design-token-from-link-01', '#/setup'),
    connection: null,
    note: 'Opened a setup link whose service is neither this laptop nor https.',
  },
  {
    id: 'home-setup-bad-link-token',
    group: 'home',
    title: 'Setup link · bad token',
    route: setupLink(SERVICE, 'x', '#/setup'),
    connection: null,
  },
  {
    id: 'home-setup-address-rejected',
    group: 'home',
    title: 'Setup · typed address rejected',
    route: '#/setup',
    connection: null,
    after: async d => {
      await typeInto(d, 'input[type="url"]', 'http://example.com')
      await click(d, 'button.primary', 'Connect')
    },
  },
  {
    id: 'home-setup-token-rejected',
    group: 'home',
    title: 'Setup · typed token rejected',
    route: '#/setup',
    connection: null,
    after: async d => {
      await typeInto(d, 'input[type="url"]', 'http://192.168.1.20:8790')
      await typeInto(d, 'input[type="password"]', 'abc123')
      await click(d, 'button.primary', 'Connect')
    },
  },
  {
    id: 'home-set-up-notice',
    group: 'home',
    title: 'Phone just set up',
    route: setupLink(SERVICE, 'design-token-from-link-01'),
    connection: null,
    api: w => ({ ...w, talks: [] }),
    note: 'Opened a valid setup link: the notice above an empty home.',
  },

  // First run and New pitch
  {
    id: 'home-empty',
    group: 'home',
    title: 'Home · no pitches yet',
    route: '#/',
    api: { talks: [] },
    note: 'The glasses, one line, Upload your deck (and the sample as a text button).',
  },
  {
    id: 'home-new-pitch',
    group: 'home',
    title: 'New pitch',
    route: '#/new',
  },
  {
    id: 'home-new-pitch-name-missing',
    group: 'home',
    title: 'New pitch · first name missing',
    route: '#/new',
    after: d => click(d, 'button.primary', 'Upload your deck').then(() => {}),
  },
  {
    id: 'home-new-pitch-bad-minutes',
    group: 'home',
    title: 'New pitch · time limit out of range',
    route: '#/new',
    after: async d => {
      await typeInto(d, NAME, 'Maya')
      await typeInto(d, 'input[type="number"]', '500')
      await click(d, 'button', 'Try the sample pitch')
    },
  },
  {
    id: 'home-new-pitch-wrong-file',
    group: 'home',
    title: 'New pitch · wrong file type',
    route: '#/new',
    note: 'A Keynote file picked: the format check before anything is created.',
    after: async d => {
      await typeInto(d, NAME, 'Maya')
      const input = await waitFor<HTMLInputElement>(d, 'input[type="file"]')
      const dt = new DataTransfer()
      dt.items.add(new File(['keynote'], 'Campus Crate.key', { type: 'application/x-iwork-keynote-sffkey' }))
      input.files = dt.files
      input.dispatchEvent(new Event('change'))
      await sleep(120)
    },
  },
  {
    id: 'home-new-pitch-creating',
    group: 'home',
    title: 'New pitch · creating',
    route: '#/new',
    api: w => {
      w.routes.push({ method: 'PUT', path: '/talks/:id', reply: 'hang' })
    },
    note: 'PUT /talks/:id never answers: buttons disabled, “Creating your pitch…”.',
    after: async d => {
      await typeInto(d, NAME, 'Maya')
      await click(d, 'button', 'Try the sample pitch')
    },
  },
  {
    id: 'home-new-pitch-saving',
    group: 'home',
    title: 'New pitch · saving the deck',
    route: '#/new',
    api: w => {
      w.routes.push({ method: 'POST', path: '/talks/:id/sources', reply: 'hang' })
    },
    note: 'The sample PDF is read for real (Opening… Reading n of N…), then saving never answers.',
    after: async d => {
      await typeInto(d, NAME, 'Maya')
      await click(d, 'button', 'Try the sample pitch')
      await waitFor(d, STATUS, 'Saving…', 20_000)
    },
  },
  {
    id: 'home-new-pitch-create-failed',
    group: 'home',
    title: 'New pitch · couldn’t create',
    route: '#/new',
    api: w => {
      w.routes.push({ method: 'PUT', path: '/talks/:id', reply: { status: 500, body: { error: 'database is locked' } } })
    },
    after: async d => {
      await typeInto(d, NAME, 'Maya')
      await click(d, 'button', 'Try the sample pitch')
      await waitFor(d, STATUS, 'Couldn’t create it')
    },
  },
  {
    id: 'home-new-pitch-save-failed',
    group: 'home',
    title: 'New pitch · deck not saved',
    route: '#/new',
    api: w => {
      w.routes.push({ method: 'POST', path: '/talks/:id/sources', reply: { status: 500, body: { error: 'internal error' } } })
    },
    note: 'The pitch was made, then saving the deck failed: the error and a link to the new pitch’s Deck tab.',
    after: async d => {
      await typeInto(d, NAME, 'Maya')
      const input = await waitFor<HTMLInputElement>(d, 'input[type="file"]')
      const res = await fetch(`${import.meta.env.BASE_URL}fixtures/demo-day-pitch.pdf`)
      const dt = new DataTransfer()
      dt.items.add(new File([await res.arrayBuffer()], 'Campus-Crate-demo-day.pdf', { type: 'application/pdf' }))
      input.files = dt.files
      input.dispatchEvent(new Event('change'))
      await waitFor(d, STATUS, 'Open the pitch', 20_000)
    },
  },
  {
    id: 'home-new-pitch-running',
    group: 'home',
    title: 'New pitch · while a pitch runs',
    route: '#/new',
    opts: { session: fakeSession({ running: true }) },
    note: 'Options open: “Use it on the glasses” off and disabled.',
  },

  // Your pitches
  {
    id: 'home-ready',
    group: 'home',
    title: 'Your pitches · glasses ready',
    route: '#/',
    note: 'Four pitches as rows: the name and when this phone last opened it (today, yesterday, a date), newest first. Glasses at 78 %: a pill under the hero.',
  },
  {
    id: 'home-with-sample',
    group: 'home',
    title: 'Your pitches · with the sample',
    route: '#/',
    api: w => withSamplePitch(w),
    note: 'A pitch titled as the sample turns the ⋯ menu’s “Try the sample pitch” into “Sample pitch”. Never opened here, it says “Added today” and sorts by when it was made (8 min ago).',
  },
  {
    id: 'home-flash',
    group: 'home',
    title: 'Your pitches · saved message',
    route: `#/?flash=${encodeURIComponent('Saved “Campus Crate · demo day”.')}`,
    note: 'Where a pitch’s Done bar lands.',
  },
  {
    id: 'home-deleted-notice',
    group: 'home',
    title: 'Your pitches · pitch deleted',
    route: `#/talk/${CAMPUS}/team`,
    after: async d => {
      const btn = await waitFor(d, 'button.danger', 'Delete this pitch', 15_000)
      btn.click()
      await sleep(60)
      btn.click()
      // Long wait: under the whole canvas's load (every frame drawing at once) the delete can take a while.
      await waitFor(d, '.ui-note', 'Deleted', 15_000)
    },
    note: 'Team → Delete this pitch, tapped twice, lands here. Campus Crate is gone, so the glasses move to another pitch.',
  },
  {
    id: 'home-glasses-off',
    group: 'home',
    title: 'Glasses not connected',
    route: '#/',
    api: { glasses: notConnected() },
  },
  {
    id: 'home-glasses-running',
    group: 'home',
    title: 'Pitch running on the glasses',
    route: '#/',
    api: { glasses: glassesRunning('live') },
    note: 'The pill under the glasses links to the glasses live screen.',
  },
  {
    id: 'home-cue-server-unreachable',
    group: 'home',
    title: 'Cue server unreachable',
    route: '#/',
    api: { glasses: cueServerOffline('offline') },
  },
  {
    id: 'home-glasses-laptop-offline',
    group: 'home',
    title: 'Glasses chip · laptop offline',
    route: '#/',
    api: w => {
      w.routes.push({ method: 'GET', path: '/glasses', reply: 'offline' })
    },
    note: 'Pitches load but GET /glasses fails.',
  },
  {
    id: 'home-rehearsal-running',
    group: 'home',
    title: 'Rehearsal running on this device',
    route: '#/',
    opts: { session: fakeSession({ running: true }) },
  },

  // Header pills
  {
    id: 'home-ai-offline',
    group: 'home',
    title: 'Header · AI offline',
    route: '#/',
    api: health({ assistant: 'offline' }),
  },
  {
    id: 'home-ai-simulated',
    group: 'home',
    title: 'Header · AI simulated',
    route: '#/',
    api: health({ assistant: 'connected', assistant_simulated: true }),
  },
  {
    id: 'home-no-ai',
    group: 'home',
    title: 'Header · no AI',
    route: '#/',
    api: health({ assistant: 'off' }),
  },

  // Errors
  {
    id: 'home-laptop-offline-error',
    group: 'home',
    title: 'Laptop offline',
    route: '#/',
    api: { offline: true },
    note: 'Nothing answers: the error card and the Laptop offline pill.',
  },
  {
    id: 'home-link-expired-error',
    group: 'home',
    title: 'Setup link no longer valid',
    route: '#/',
    api: w => {
      w.routes.push({ method: 'GET', path: '/talks', reply: { status: 401, body: { error: 'unauthorized' } } })
    },
  },
  {
    id: 'home-setup-connected',
    group: 'home',
    title: 'Setup · already connected',
    route: '#/setup',
    note: 'Address filled in, with “Forget this laptop”.',
  },

  // Past pitches and the phone check
  {
    id: 'home-past-pitches',
    group: 'home',
    title: 'Past pitches',
    route: '#/live',
    api: w => {
      w.glasses = glassesRunning('live')
      w.sessions[CAMPUS] = [
        { session_id: RUN_SESSION, talk_id: CAMPUS, state: 'live', started_at: ago(1.6), ended_at: null, notes: 0, review: false },
        { session_id: 'sess-campus-3', talk_id: CAMPUS, state: 'ended', started_at: ago(45), ended_at: ago(41.3), notes: 2, review: false },
        { session_id: PAST_SESSION, talk_id: CAMPUS, state: 'ended', started_at: ago(60 * 20), ended_at: ago(60 * 20 - 4), notes: 1, review: true },
        { session_id: OLDER_SESSION, talk_id: CAMPUS, state: 'ended', started_at: ago(60 * 25), ended_at: ago(60 * 25 - 5), notes: 0, review: true },
      ]
    },
    note: 'Rows: running on the glasses, no review yet, review ready (×2).',
  },
  {
    id: 'home-past-pitches-empty',
    group: 'home',
    title: 'Past pitches · none yet',
    route: '#/live',
    api: w => {
      w.sessions[CAMPUS] = []
    },
  },
  {
    id: 'home-probe',
    group: 'home',
    title: 'Phone check',
    route: '#/probe',
    note: 'Automatic checks, then the report sent to the laptop.',
    after: d => waitFor(d, 'p[role=status]', 'Report sent').then(() => {}),
  },
]
