// Live mode settings. In the repo they stay empty, so the agent runs the Step 2 demo, and a
// GitHub import into Studio never holds the token. `npm run live` (tools/make-live.mjs) writes a
// separate copy of the agent outside the repo with these filled in, reading the token from
// ~/.subtext-token without printing it. lib/config.test.ts fails if a value is committed here.
export const LIVE = {
  /** wss://<speech-service domain>, no path. */
  server: '',
  /** SUBTEXT_TOKEN. Sent as Authorization: Bearer on the socket upgrade. */
  token: '',
  /** The talk the phone app (or tools/make-live.mjs --prep) prepared on the server. */
  talkId: '',
  /** Simulator tests only: a URL of raw 16 kHz mono s16le PCM to stream instead of the mic. */
  replayUrl: '',
  /** Demo build that sends every temple key to the server log (make-live --keylog). No pitch starts. */
  keyLog: false,
  /** The commit the copy was built from (make-live), shown in the key log so we know what's on the glasses. */
  build: '',
}
