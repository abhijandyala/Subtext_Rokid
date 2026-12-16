// One frame on the design canvas: a screen of the Rokid phone app in one state, mounted for real in an
// iframe (frame.html) with fetch() answered from a fake laptop (world.ts, mock.ts).
import type { Connection } from '../phone/connection'
import type { PhoneOptions } from '../phone/phone'
import type { ApiWorld } from './world'

export type GroupKey = 'home' | 'deck-learned' | 'settings' | 'start' | 'live-review'

export interface DesignState {
  /** Unique across all states; the frame's URL is /frame.html?state=<id>. */
  id: string
  group: GroupKey
  title: string
  /** The app's hash route, e.g. '#/talk/talk-campus/start'. */
  route: string
  /** Changes to the base world (world.ts): top-level fields to replace, or a function that edits the world
   *  in place (or returns a new one). Builders in world.ts help, e.g. { glasses: notConnected() }. */
  api?: Partial<ApiWorld> | ((w: ApiWorld) => ApiWorld | void)
  /** Extra PhoneOptions, over the frame's defaults (rehearse: true, glassesTalkId 'talk-campus', a stopped
   *  session). E.g. { glassesTalkId: 'talk-club' } or { session: fakeSession({ running: true }) }. */
  opts?: Partial<PhoneOptions>
  /** The phone's saved laptop. Default: http://localhost:8790 with a fake token. null: not set up (setup screen). */
  connection?: Connection | null
  /** localStorage before mount (each frame has its own, in memory). */
  storage?: Record<string, string>
  /** Runs after the first screen is drawn: clicks, typing (see after.ts for helpers). */
  after?: (doc: Document) => void | Promise<void>
  /** Shown on the canvas under the frame's title. */
  note?: string
}
