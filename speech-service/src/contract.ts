// The contract lives in Abhi's app (single source of truth). This service
// imports it directly so both sides always compile against the same types.
export * from '../../glasses-app/src/contract/events'
export * from '../../glasses-app/src/contract/audio-frame'
export { validateMessage, validateInbound } from '../../glasses-app/src/contract/validate'
export * from '../../glasses-app/src/contract/settings'
