// rudy as a library: profile a transcript corpus, or build on the streaming scanner and the
// Claude Code attribution. This is the whole public API; everything else is internal.

export {
  profileCorpus, renderText, renderJson, unaccountedBytes, condensedBytes, SCHEMA_VERSION, AttributionError,
  type CorpusProfile, type FileProfile, type Totals, type Skipped, type ProfileOptions,
} from './features/profile/index.ts';
export {
  ClaudeCodeRecords, CATEGORIES, listTranscripts,
  type Category, type Tally, type RecordProfile, type ToolResult, type TranscriptFile, type Listing,
} from './formats/claude-code/index.ts';
export { JsonlScanner, HashSet64, SMALL_MAX, HASH_MIN, MAX_DEPTH, type ScanHandler } from './lib/index.ts';
export { lockNetwork, isNetworkLocked, EgressBlockedError } from './runtime/index.ts';
