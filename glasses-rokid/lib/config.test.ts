// The committed config must stay empty: the token lives only in Railway, ~/.subtext-token and the
// live copy tools/make-live.mjs writes outside the repo.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AGENT_VERSION, LIVE } from './config.ts'

test('lib/config.ts in the repo is demo mode: no server, token, talk, replay or key log', () => {
  assert.deepEqual(LIVE, { server: '', token: '', talkId: '', replayUrl: '', keyLog: false })
})

test('AGENT_VERSION names the Rokid build for device_hello', () => {
  assert.match(AGENT_VERSION, /^rokid-\d+\.\d+\.\d+$/)
})
