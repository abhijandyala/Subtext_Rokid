// The committed config must stay empty: the token lives only in Railway, ~/.subtext-token and the
// live copy tools/make-live.mjs writes outside the repo.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { LIVE } from './config.ts'

test('lib/config.ts in the repo is demo mode: no server, token, talk, replay or key log', () => {
  assert.deepEqual(LIVE, { server: '', token: '', talkId: '', replayUrl: '', keyLog: false, build: '' })
})
