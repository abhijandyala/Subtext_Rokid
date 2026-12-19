// Live mode settings. In the repo they stay empty, so the agent runs the Step 2 demo, and a
// GitHub import into Studio never holds the token. `npm run live` (tools/make-live.mjs) writes a
// separate copy of the agent outside the repo with these filled in, reading the token from
// ~/.subtext-token without printing it. lib/config.test.ts fails if a value is committed here.
//
// With a server and token but no talkId, the page waits in standby for the phone's Start
// (device_start). A talkId makes it start that talk at once instead (aix preview, simulator tests).
export const LIVE = {
  /** wss://<speech-service domain>, no path. */
  server: '',
  /** SUBTEXT_TOKEN. Sent as Authorization: Bearer on the socket upgrade. */
  token: '',
  /** Empty: standby, the phone starts each pitch. Set: start this talk (make-live --talk) at once. */
  talkId: '',
  /** Simulator tests only: a URL of raw 16 kHz mono s16le PCM to stream instead of the mic. */
  replayUrl: '',
  /** Demo build that sends every temple key to the server log (make-live --keylog). No pitch starts. */
  keyLog: false,
}

/** This build, as device_hello reports it to the phone. Bump it when the glasses' behaviour changes. */
export const AGENT_VERSION = 'rokid-1.4.1'
