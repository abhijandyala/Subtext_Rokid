// Design states: Settings (the Settings tab, #/talk/:id/settings; only in rehearse mode). Each is a
// DesignState (../types.ts) over the base world (../world.ts), in the order a speaker meets them: a new
// pitch on their default, the three presets, each folded group open, changes, saving, the lock, errors.
// Last, the phone-level Settings (#/settings, from Home): the defaults for new pitches.
import type { DesignState } from '../types'
import { click, open, sleep, waitFor } from '../helpers'
import { CAMPUS, settingsDoc, type ApiWorld, type MockRoute } from '../world'

const ROUTE = `#/talk/${CAMPUS}/settings`
const DEFAULTS = '#/settings'
const GROUP = 'details.ph-sx-group'

/** Campus Crate's settings: a preset, saved for this pitch, optionally changed. */
const withSettings = (preset: 'calm' | 'standard' | 'coach', change?: Parameters<typeof settingsDoc>[2]) => (w: ApiWorld) => {
  w.settings[CAMPUS] = settingsDoc(preset, true, change)
}
/** Standard with the Lens text at Extra large, the lines at the top, and a 2 s wait before a cue. */
const threeChanges = withSettings('standard', s => {
  s.lens.text_size = 'xl'
  s.lens.position = 'top'
  s.cues.wait_ms = 2000
})
const route = (r: MockRoute) => (w: ApiWorld) => void w.routes.push(r)

/** Open one folded group by its row label (Lens, Cues, Questions, Timing, Controls, Review). */
const openGroup = (label: string) => async (d: Document) => {
  const group = await open(d, GROUP, label)
  // A group low on the page (Timing, Controls, Review) scrolls up to just under the pinned lens preview.
  const win = d.defaultView
  const top = group.getBoundingClientRect().top
  if (!win || top < win.innerHeight * 0.6) return
  const pinned = d.querySelector('.ph-sx-preview')?.getBoundingClientRect().height ?? 0
  win.scrollTo(0, win.scrollY + top - pinned - 24)
}

/** The toast (Reset all, Save as my default) hides itself after 8 s; a still frame keeps it up until Undo is pressed.
 *  It shows in place of the buttons that made it, at the bottom of the page: scroll there, as the speaker had. */
async function keepToast(d: Document) {
  const toast = await waitFor<HTMLElement>(d, '.ph-toast')
  d.defaultView?.scrollTo(0, d.documentElement.scrollHeight)
  let undone = false
  toast.addEventListener('click', e => ((e.target as Element).closest('button') ? (undone = true) : undefined), true)
  new MutationObserver(() => {
    if (toast.hidden && !undone) toast.hidden = false
  }).observe(toast, { attributes: true, attributeFilter: ['hidden'] })
}

export const states: DesignState[] = [
  // ── first visit, the presets ──────────────────────────────────────────────
  {
    id: 'settings-your-default',
    group: 'settings',
    title: 'New pitch · on your default',
    route: ROUTE,
    api: w => void delete w.settings[CAMPUS],
    note: 'Nothing saved for this pitch yet: the lens caption reads “Your default”.',
  },
  {
    id: 'settings-standard',
    group: 'settings',
    title: 'Standard',
    route: ROUTE,
    note: 'Saved for this pitch. Every group folded.',
  },
  {
    id: 'settings-calm',
    group: 'settings',
    title: 'Calm',
    route: ROUTE,
    api: withSettings('calm'),
  },
  {
    id: 'settings-coach',
    group: 'settings',
    title: 'Coach me',
    route: ROUTE,
    api: withSettings('coach'),
  },

  // ── each folded group open (Standard) ─────────────────────────────────────
  {
    id: 'settings-open-lens',
    group: 'settings',
    title: 'Lens open',
    route: ROUTE,
    after: openGroup('Lens'),
  },
  {
    id: 'settings-open-cues',
    group: 'settings',
    title: 'Cues open',
    route: ROUTE,
    after: openGroup('Cues'),
    note: 'Wait, gap, repeat, room, and the ten cue types.',
  },
  {
    id: 'settings-open-questions',
    group: 'settings',
    title: 'Questions open',
    route: ROUTE,
    after: openGroup('Questions'),
    note: 'AI answers from the deck, script and notes, and questions it can’t answer go to the team on Telegram.',
  },
  {
    id: 'settings-timer-off',
    group: 'settings',
    title: 'Lens open · timer off',
    route: ROUTE,
    api: withSettings('standard', s => {
      s.lens.timer = 'off'
    }),
    after: openGroup('Lens'),
    note: 'No clock in the sample’s corner (Time left shows 3:12 there, Since start 1:48).',
  },
  {
    id: 'settings-open-timing',
    group: 'settings',
    title: 'Timing open',
    route: ROUTE,
    after: openGroup('Timing'),
    note: 'The pitch has a 4:00 limit.',
  },
  {
    id: 'settings-timing-no-limit',
    group: 'settings',
    title: 'Timing open · no time limit',
    route: ROUTE,
    api: w => {
      w.talks = w.talks.map(t => (t.talk_id === CAMPUS ? { ...t, time_limit_s: null } : t))
    },
    after: openGroup('Timing'),
    note: 'The warnings say to set a limit under Team.',
  },
  {
    id: 'settings-open-controls',
    group: 'settings',
    title: 'Controls open',
    route: ROUTE,
    after: openGroup('Controls'),
  },
  {
    id: 'settings-open-review',
    group: 'settings',
    title: 'Review open',
    route: ROUTE,
    after: openGroup('Review'),
    note: 'No filler words yet, so the field shows its placeholder.',
  },

  // ── changing things ───────────────────────────────────────────────────────
  {
    id: 'settings-custom-changes',
    group: 'settings',
    title: 'Custom · 3 changes',
    route: ROUTE,
    api: threeChanges,
    after: openGroup('Lens'),
    note: 'Text Extra large, lines at the top, 2 s wait. Lens open to show the dots.',
  },
  {
    id: 'settings-reset-toast',
    group: 'settings',
    title: 'Reset all · undo toast',
    route: ROUTE,
    api: threeChanges,
    after: async d => {
      await click(d, '.ph-sx-foot button', 'Reset all')
      await keepToast(d)
    },
    note: 'The app hides the toast after 8 s; this frame keeps it up.',
  },
  {
    id: 'settings-not-saved',
    group: 'settings',
    title: 'Change not saved',
    route: ROUTE,
    api: route({ method: 'PUT', path: '/talks/:id/settings', reply: 'offline' }),
    after: async d => {
      await click(d, '.ph-preset', 'Calm')
      await sleep(800)
    },
    note: 'Picked Calm while the laptop was unreachable.',
  },
  {
    id: 'settings-saved-default',
    group: 'settings',
    title: 'Saved as my default',
    route: ROUTE,
    api: withSettings('coach'),
    after: async d => {
      await click(d, '.ph-sx-foot button', 'Save as my default')
      await waitFor(d, '.ph-toast', 'Saved as your default')
      await keepToast(d)
    },
  },
  {
    id: 'settings-default-error',
    group: 'settings',
    title: 'Default not saved',
    route: ROUTE,
    api: route({ method: 'PUT', path: '/settings/default', reply: { status: 500, body: { error: 'internal error' } } }),
    after: async d => {
      await click(d, '.ph-sx-foot button', 'Save as my default')
      await waitFor(d, '.ph-toast.danger')
      await keepToast(d)
    },
    note: 'The laptop answered 500; the app shows its error text as is.',
  },

  // ── pitch day ─────────────────────────────────────────────────────────────
  {
    id: 'settings-locked',
    group: 'settings',
    title: 'Locked for pitch day',
    route: ROUTE,
    api: withSettings('standard', s => void (s.locked = true)),
    after: openGroup('Lens'),
    note: 'Presets, rows and Reset all are read-only. Lens open.',
  },
  {
    id: 'settings-unlock-confirm',
    group: 'settings',
    title: 'Unlock?',
    route: ROUTE,
    api: withSettings('standard', s => void (s.locked = true)),
    after: async d => {
      await click(d, 'input[aria-label="Lock for pitch day"]')
    },
  },

  // ── errors ────────────────────────────────────────────────────────────────
  {
    id: 'settings-load-error',
    group: 'settings',
    title: 'Settings couldn’t load',
    route: ROUTE,
    api: route({ method: 'GET', path: '/talks/:id/settings', reply: 'offline' }),
    note: 'The talk loaded, then the laptop dropped.',
  },

  // ── the defaults for new pitches (#/settings, from Home) ──────────────────
  {
    id: 'settings-defaults',
    group: 'settings',
    title: 'Defaults · built-in',
    route: DEFAULTS,
    note: 'From Home (Settings, or the ⋯ menu). Nobody saved defaults yet: Standard, no save word. No pitch lock, no “Save as my default”.',
  },
  {
    id: 'settings-defaults-saved',
    group: 'settings',
    title: 'Defaults · saved',
    route: DEFAULTS,
    api: w => void (w.defaultSettings = settingsDoc('coach', true, s => void (s.lens.text_size = 'large'))),
    after: openGroup('Lens'),
    note: 'Saved defaults (Coach me, larger text): the caption says Saved. Lens open to show the change dot.',
  },
  {
    id: 'settings-defaults-saving',
    group: 'settings',
    title: 'Defaults · saving',
    route: DEFAULTS,
    api: route({ method: 'PUT', path: '/settings/default', reply: 'hang' }),
    after: async d => {
      await click(d, '.ph-preset', 'Calm')
      await sleep(800)
    },
    note: 'Picked Calm; PUT /settings/default never answers.',
  },
  {
    id: 'settings-defaults-not-saved',
    group: 'settings',
    title: 'Defaults · not saved',
    route: DEFAULTS,
    api: route({ method: 'PUT', path: '/settings/default', reply: 'offline' }),
    after: async d => {
      await click(d, '.ph-preset', 'Calm')
      await waitFor(d, '.ph-sx-save', 'Not saved')
    },
    note: 'Picked Calm while the laptop was unreachable.',
  },
  {
    id: 'settings-defaults-load-error',
    group: 'settings',
    title: 'Defaults · couldn’t load',
    route: DEFAULTS,
    api: route({ method: 'GET', path: '/settings/default', reply: 'offline' }),
    note: 'GET /settings/default didn’t answer.',
  },
]
