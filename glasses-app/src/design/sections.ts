// The canvas's second level: inside each flow group, frames that share one screen layout sit together in a
// section, so a change to that layout can be judged across all its states at once. A state not listed here
// lands in an "Unsorted" section of its own group.
import type { GroupKey } from './types'

export interface Section {
  group: GroupKey
  title: string
  /** State ids, in the order shown. */
  ids: string[]
}

export const SECTIONS: Section[] = [
  // ── 1. Home & setup ──
  { group: 'home', title: 'Connect this phone', ids: ['home-setup-not-connected', 'home-setup-bad-link-address', 'home-setup-bad-link-token', 'home-setup-address-rejected', 'home-setup-token-rejected', 'home-setup-connected'] },
  { group: 'home', title: 'Home · first time (no pitches)', ids: ['home-empty'] },
  {
    group: 'home',
    title: 'Home · your pitches',
    ids: ['home-ready', 'home-set-up-notice', 'home-flash', 'home-deleted-notice', 'home-glasses-off', 'home-glasses-running', 'home-cue-server-unreachable', 'home-glasses-laptop-offline', 'home-rehearsal-running', 'home-ai-offline', 'home-ai-simulated', 'home-no-ai'],
  },
  { group: 'home', title: 'Laptop errors', ids: ['home-laptop-offline-error', 'home-link-expired-error'] },
  {
    group: 'home',
    title: 'New pitch',
    ids: ['home-new-pitch', 'home-new-pitch-name-missing', 'home-new-pitch-bad-minutes', 'home-new-pitch-wrong-file', 'home-new-pitch-creating', 'home-new-pitch-saving', 'home-new-pitch-create-failed', 'home-new-pitch-save-failed', 'home-new-pitch-running'],
  },
  { group: 'home', title: 'Past pitches', ids: ['home-past-pitches', 'home-past-pitches-empty', 'live-past'] },
  { group: 'home', title: 'Phone check', ids: ['home-probe'] },

  // ── 2. Deck & what it learned ──
  { group: 'deck-learned', title: 'Deck tab', ids: ['deck-empty', 'deck-uploading', 'deck-with-files', 'deck-unreadable-file', 'deck-flash-removed'] },
  { group: 'deck-learned', title: 'Paste or type text', ids: ['deck-paste-text', 'deck-paste-filled', 'deck-paste-replace'] },
  {
    group: 'deck-learned',
    title: 'One file, slide by slide',
    ids: ['deck-source-pdf', 'deck-source-saved', 'deck-source-type-page', 'deck-source-saved-at', 'deck-source-text', 'deck-source-docx', 'deck-source-pptx', 'deck-source-remove-armed', 'deck-source-removed'],
  },
  {
    group: 'deck-learned',
    title: 'What it learned',
    ids: ['learned-points', 'learned-no-deck', 'learned-reading', 'learned-waiting', 'learned-no-assistant', 'learned-flash', 'learned-fixing', 'learned-fix-readback', 'learned-drop-readback', 'learned-done-blocked', 'learned-corrections', 'learned-simulated'],
  },
  {
    group: 'deck-learned',
    title: 'Your script',
    ids: ['script-one-at-a-time', 'script-all-lines', 'script-editing', 'script-sounds-written', 'script-edit-saved', 'script-edit-back', 'script-no-lines-yet'],
  },
  {
    group: 'deck-learned',
    title: 'Facts that disagree',
    ids: ['conflicts-unresolved', 'conflicts-checking', 'conflicts-none', 'conflicts-confirm', 'conflicts-other-value', 'conflicts-stale', 'conflicts-resolved'],
  },
  { group: 'deck-learned', title: 'Team, timing and teammate notes', ids: ['team-full', 'team-new', 'team-add-presenter', 'team-saved', 'team-invite', 'team-speaker-link', 'team-old-service', 'team-delete-armed'] },
  { group: 'deck-learned', title: 'What’s recorded', ids: ['before-start'] },

  // ── 3. Settings ──
  { group: 'settings', title: 'Presets (top of Settings)', ids: ['settings-standard', 'settings-calm', 'settings-coach', 'settings-your-default', 'settings-custom-changes'] },
  { group: 'settings', title: 'One group open', ids: ['settings-open-lens', 'settings-open-cues', 'settings-open-timing', 'settings-timing-no-limit', 'settings-open-controls', 'settings-open-review'] },
  { group: 'settings', title: 'Saving, reset and lock', ids: ['settings-reset-toast', 'settings-not-saved', 'settings-saved-default', 'settings-default-error', 'settings-locked', 'settings-unlock-confirm'] },
  { group: 'settings', title: 'Couldn’t load', ids: ['settings-load-error'] },
  { group: 'settings', title: 'Defaults for new pitches (from Home)', ids: ['settings-defaults', 'settings-defaults-saved', 'settings-defaults-saving', 'settings-defaults-not-saved', 'settings-defaults-load-error'] },

  // ── 4. Start ──
  {
    group: 'start',
    title: 'The Start button',
    ids: ['start-ready', 'start-not-connected', 'start-ready-custom-locked', 'start-ready-old-build', 'start-unsettled-facts', 'start-no-points', 'start-starting', 'start-refused-no-glasses', 'start-refused-busy', 'start-refused-offline'],
  },
  { group: 'start', title: 'Already running', ids: ['start-running', 'start-busy', 'start-rehearsal-running'] },
  { group: 'start', title: 'Can’t start (error cards)', ids: ['start-looking', 'start-server-offline', 'start-server-not-configured', 'start-laptop-offline'] },

  // ── 5. Live & review ──
  { group: 'live-review', title: 'Before it’s live', ids: ['glasses-starting', 'glasses-connecting', 'glasses-idle', 'glasses-start-failed', 'glasses-laptop-unreachable'] },
  {
    group: 'live-review',
    title: 'Live · the lens on the phone',
    ids: ['glasses-live-next', 'glasses-live-no-cue', 'glasses-live-answer', 'glasses-live-check', 'glasses-live-time', 'glasses-live-cue-hidden', 'glasses-live-large-text', 'glasses-live-end-armed', 'glasses-live-holding', 'glasses-live-over-time', 'glasses-live-cues-offline', 'glasses-live-reconnecting', 'glasses-live-lost', 'glasses-live-cue-server-down', 'glasses-live-laptop-down'],
  },
  { group: 'live-review', title: 'After End', ids: ['glasses-ending', 'glasses-review-late'] },
  { group: 'live-review', title: 'Review', ids: ['review-full', 'review-pending', 'review-at-moment', 'review-fast', 'review-slow', 'review-stopped-early', 'review-nothing-heard', 'review-nothing-heard-gap', 'review-old', 'review-team', 'review-simulated', 'review-notion-saved', 'review-delete-armed', 'review-not-on-phone'] },
  { group: 'live-review', title: 'Rehearsal on this device', ids: ['live-rehearsal-cue', 'live-rehearsal-no-cue', 'live-rehearsal-g2-lens', 'live-rehearsal-mic-lost', 'live-rehearsal-end-armed'] },
]
