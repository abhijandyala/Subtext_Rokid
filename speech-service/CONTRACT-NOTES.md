# Contract v0: Adhvik's review

Answers to the questions in `docs/contract.md` §8. I'm OK with v0 as written. Nothing here needs a breaking change.
The service imports `glasses-app/src/contract/` read-only, so if a type in that folder changes, my typecheck fails until I catch up.

| # | Question | Answer |
|---|---|---|
| 1 | Socket | Yes. The service hosts `ws://<host>:8787` and accepts any path (`/session` works). It uses one socket per session, with JSON plus binary frames. Prep works on the same socket. The bot backend can also use HTTP: `POST /v0/messages` (one message or an array; returns `prep_result` and `conflicts`) and `GET /v0/talks/:id`. I send `prep_result` and `conflicts` after `session_start`, and again to every socket that touched the talk whenever it changes. |
| 2 | Turns | Implemented as you proposed. `turn_id` goes up when a **final** utterance is a question, and again on the first final non-question after it. A question's partial `transcript_update` therefore still carries the old turn, and its final carries the new one. |
| 3 | Holding cues | Yes. Cues go out during speech **without** `pause_id` and wait for the next `pause_start` of the same turn. When I swap a cue as a pause opens, I send `cue_clear(old)` and then `cue_show(new)` (no `pause_id`) immediately before `pause_start`. I only attach a `pause_id` when a cue arrives inside a pause that is already open. |
| 4 | Priority | 1–10 is fine. Values in use: contradiction 9 · answer 8 · finish 7 · precision or deferred answer 6 · back-to or skipped 5 · next 4 · timing or handoff 3. |
| 5 | Audio | 100 ms frames are fine; no batching. `speaker_role` is used: the majority hint over an utterance gives `wearer`, `other` or `uncertain`. `direction` isn't used yet. Gaps come from `capture_gap`, `capture_status: broken` **and** `sample_offset` jumps (more than 50 ms), and are merged. |
| 6 | `ui_feedback` | Keep it. `dismiss` puts that cue's idea on a 30 s cooldown so it isn't offered again straight away, and `recall` lifts the cooldown. It is never treated as spoken. |
| 7 | Missing? | Nothing blocking. Notes: cue IDs are `c-N` and pause IDs `pz-N`, per session. Timing and handoff cues use `label: "TIME"` / `"HANDOFF"`, `sources: []`. A section owned by the other presenter gets **no** main-line cue for the wearer. |

## Behaviour you can rely on
- `pause_start` is sent even with no AI cue, only after about 400 ms of real speech in the session. It is never sent during or right after an audio gap: fresh speech is needed first.
- A cue on the lens is never replaced during speech; any swap happens at the next pause. `cue_clear` reasons:
  - `spoken`: its substance was said; `evidence_utterance_id` is set.
  - `stale`: a deferred question, or its source was removed.
  - `superseded`: replaced by another cue.
  - `expired`: a timing cue that no longer applies.
- After a `source_upsert` or `correction_confirmed`, an open cue gets a `cue_update` with the new revision and text, or a `cue_clear stale` if its fact no longer exists.
- A second `session_end` re-sends the same `session_review` (same `msg_id`), which your dedupe drops.
- `prep_result` points carry `line` and `line_source` (Dec 19): the sentence the steady next line shows for that point, exactly as the lens shows it. Order: the speaker's own edit (`yours`), their uploaded script (`script`), a line the model wrote from the slides (`written`), a sentence built from the outline (`outline`). A point with no `line` is never on the wearer's lens (slide furniture, or a teammate's part). The outline comes first with `outline` lines; a second `prep_result` follows when the written lines are ready.
- Editing a line: send `correction_confirmed` with `point_id`, `resolution: "custom_value"`, `value` = the line. The point then shows `line_source: "yours"`, and its `summary` becomes the line. The line's figures replace the point's figures for cues.
- Editing from What it learned sends "label · sentence": the line is the sentence part only.
- Undoing an edit ("back to the generated line"): send a newer `correction_confirmed` with the same `point_id`, a new `correction_id`, a later `confirmed_wall` and `resolution: "use_option"`. On a point correction `option_index` is ignored, so it may be absent or any number. The latest correction per point wins; the generated line comes back from memory or the cache without a new model call. (A `custom_value` with an empty `value` does the same here, but notes-service refuses an empty value.)
- From the phone today that is `POST /talks/<talk_id>/corrections` to notes-service with `{ point_id, resolution: "use_option", option_index: 0, version }` (`version` as for any point edit). notes-service needs an `option_index` for `use_option`; 0 is fine, the speech service ignores it for a point.

## Replays for your UI
`speech-service/traces/*.jsonl` use your fake-gateway scenario format (`t_ms`, `from`, `msg` with `"$SESSION"`). They hold real service output for the PRD runs A, B and C, the integration check and the breath/mic test. Copy one into your scenarios folder to play it into the lens.
The talk they assume is `speech-service/fixtures/demo-talk.json` (`talk-demo`, you are `p-abhi` and the wearer, 180 s limit).
