// Every frame on the design canvas, by group, in canvas order.
import type { DesignState, GroupKey } from '../types'
import { states as home } from './home'
import { states as deckLearned } from './deck-learned'
import { states as script } from './script'
import { states as settings } from './settings'
import { states as start } from './start'
import { states as liveReview } from './live-review'

export const GROUPS: Array<{ key: GroupKey; title: string }> = [
  { key: 'home', title: 'Home & setup' },
  { key: 'deck-learned', title: 'Deck & what it learned' },
  { key: 'settings', title: 'Settings' },
  { key: 'start', title: 'Start' },
  { key: 'live-review', title: 'Live & review' },
]

export const ALL_STATES: DesignState[] = [...home, ...deckLearned, ...script, ...settings, ...start, ...liveReview]
