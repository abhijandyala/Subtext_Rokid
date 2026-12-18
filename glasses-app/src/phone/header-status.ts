// The header's one status pill (top centre, only when something is wrong). Pure, so it can be tested.
import type { Health } from './api'

export interface HeaderPill {
  label: string
  tone: 'warn' | 'off'
}

/**
 * What the header says. `connected`: this phone has a saved laptop (no pill before setup). `health`: GET
 * /health, null when the laptop didn't answer. `heroSaysIt`: the screen's glasses already show this status
 * in their pill under the hero (the laptop error screens), so the header stays empty rather than say it twice.
 */
export function headerPill(connected: boolean, health: Health | null, heroSaysIt = false): HeaderPill | null {
  if (!connected || heroSaysIt) return null
  if (!health) return { label: 'Offline', tone: 'warn' }
  if (health.assistant === 'connected') return health.assistant_simulated ? { label: 'AI simulated', tone: 'warn' } : null
  if (health.assistant === 'offline') return { label: 'AI offline', tone: 'warn' }
  return { label: 'No AI', tone: 'off' }
}
