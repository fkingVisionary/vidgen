import type { ArtifactStatus, ChunkBoundary, CostBasis, PerformanceStrategy, PronunciationMethod, PronunciationStatus, PronunciationTermKind, VoiceGenerationStatus, VoiceRunKind } from './enums.ts';
import type {
  AssemblyEntry,
  ChunkPerformance,
  ChunkSpan,
  ConfigProvenance,
  ContextSettings,
  ChunkingSettings,
  DirectorMark,
  EffectiveVoiceConfig,
  NarrationTimelineEntry,
  PreparedNarration,
  ProviderSettingValues,
  SelectionMode,
  TimedWord,
  VoiceConfigOverrides,
  VoiceProfileConfig,
  VoiceProfileOrigin,
  VoiceProfileRef,
  VoiceQaFinding,
  VoiceRunConfig,
  VoiceScope,
  VoiceSettingDescriptor,
  VoiceTakeOverride,
} from './contracts/voice.ts';
import type { ChosenRunReason } from './narration.ts';
import type { PronunciationProposalView } from './pronunciation-proposal.ts';
import type { JobView } from './views.ts';

/** Read models of the Voice Engine, as the API returns them. */

/** One version of a saved profile. */
export interface VoiceProfileView {
  id: string;
  /** Null: made before saved profiles and not yet given a family. */
  familyId: string | null;
  /** The family's name when this version was made. */
  name: string;
  version: number;
  provider: string;
  voiceId: string;
  /** The voice's name at the provider, when known. */
  voiceName: string | null;
  modelId: string;
  language: string;
  outputFormat: string;
  /** Normalised by the provider: every setting it describes, defaults filled in. */
  config: VoiceProfileConfig;
  /** The family's current version (its newest). */
  current: boolean;
  /** How it was made (LEGACY: before saved profiles). */
  origin: VoiceProfileOrigin | { kind: 'LEGACY' };
  /** What changed from the version before it in its family ("performance: restrained → expressive"); empty for v1. */
  changes: string[];
  notes: string | null;
  createdBy: string | null;
  createdAt: string;
  /** Runs that used this version (a used version is never changed). */
  runs: number;
}

/** A language version whose narration uses a saved profile. */
export interface VoiceProfileUseView {
  projectId: string;
  slug: string;
  title: string;
  language: string;
  mode: 'FOLLOW' | 'PIN';
  pinnedVersion: number | null;
}

/** A saved profile: its identity and current version. */
export interface VoiceProfileFamilyView {
  id: string;
  name: string;
  description: string | null;
  /** The library default for its provider and language. */
  isDefault: boolean;
  archived: boolean;
  /** Its current version's (null: no version yet). */
  provider: string | null;
  language: string | null;
  current: VoiceProfileView | null;
  versions: number;
  /** Language versions whose narration uses it, following its current version or pinned to one. */
  usedBy: VoiceProfileUseView[];
  /** Runs made with any of its versions. */
  runs: number;
  createdAt: string;
  updatedAt: string;
}

/** A saved profile with every version. */
export interface VoiceProfileHistoryView extends VoiceProfileFamilyView {
  /** Newest first. */
  history: VoiceProfileView[];
}

/** The profile library, with what a form needs to edit a profile for the configured provider. */
export interface VoiceProfileLibraryView {
  provider: { name: string; mock: boolean; defaultModel: string; defaultVoiceId: string | null; defaultOutputFormat: string; models: string[] };
  /** The configured provider's settings, for forms. */
  settings: VoiceSettingDescriptor[];
  /** A new profile's starting point: the house default with the provider's setting defaults. */
  defaults: VoiceProfileConfig;
  families: VoiceProfileFamilyView[];
}

/** What a language version narrates with now (what a new run would use). */
export interface VoiceProductionView {
  language: string;
  /** The project's choice (FOLLOW, PIN), else its channel's voice (CHANNEL), else the library default (DEFAULT). */
  mode: 'FOLLOW' | 'PIN' | 'CHANNEL' | 'DEFAULT';
  /** Incremented by every change of the project's choice or overrides (0: no choice made yet). */
  revision: number;
  family: { id: string; name: string; archived: boolean; isDefault: boolean } | null;
  profile: VoiceProfileView | null;
  /** Pinned while the family has a newer current version. */
  newer: { id: string; version: number } | null;
  overrides: VoiceConfigOverrides;
  effective: EffectiveVoiceConfig | null;
  provenance: ConfigProvenance;
  /** Provider settings as the model is sent them, and those it does not take. */
  sent: ProviderSettingValues;
  ignored: string[];
  /** Why a new run cannot use it (another provider or language, no voice), or null. */
  problem: string | null;
  /** Worth knowing, not blocking (an archived profile; a newer version while pinned; the house profile is made at the first plan). */
  notices: string[];
  /**
   * The project's channel, whose voice a project with no voice of its own follows (null: in no channel): its voice
   * (null: none set), and whether it narrates only with a voice chosen for it (then never the library default).
   */
  channel: { name: string; family: { id: string; name: string } | null; requireExplicit: boolean } | null;
  updatedBy: string | null;
  updatedAt: string | null;
}

/** What a take was made with, for its label. */
export interface VoiceTakeConfigView {
  base: 'RUN' | 'PRODUCTION';
  override: VoiceTakeOverride | null;
  profile: VoiceProfileRef;
  reconstructed: boolean;
  /** How it differs from the run's configuration ("performance: expressive (run: restrained)", "stability: 0.3 (run: 0.5)"): stored on the take, or the strategy difference of a take made before saved profiles. */
  differs: string[];
  /** The difference is in what the voice sounds like (voice, model, provider settings…), not only its performance. */
  identityDiffers: boolean;
}

/** What a take's request cost, estimated from the characters sent. */
export interface VoiceCostView {
  estimatedUsd: number | null;
  actualUsd: number | null;
  basis: CostBasis | null;
  note: string | null;
  /** Characters sent: the estimate's basis (an upper bound). */
  characters: number | null;
  /** Figures the provider reported, kept raw under their own name (never priced). */
  reported: { name: string; quantity: number }[];
  /** Re-estimated here from the characters sent: the ledger row was estimated from the provider's figure (before 2026-10-06). */
  reestimated: boolean;
}

/** What the run's chunks would cost and cover, before anything is generated. */
export interface VoiceEstimateView {
  chunks: number;
  words: number;
  /** Characters that would be sent (spoken text plus performance markup). */
  characters: number;
  /** Planning estimate at the script's words-per-minute (the real duration comes from the audio). */
  plannedSec: number;
  estimatedCostUsd: number | null;
  costBasis: CostBasis;
  costNote: string;
  /** Above the confirmation threshold (or the whole script): the request must be confirmed. */
  needsConfirmation: boolean;
}

/** What an audition covers (to test a voice properly, not just prove the API works). */
export interface AuditionCoverageView {
  dramaticOpening: boolean;
  explanatory: boolean;
  rhetoricalQuestion: boolean;
  number: boolean;
  nameOrPlace: boolean;
  performanceMoment: boolean;
}

export interface VoicePlanChunkView {
  index: number;
  sectionKey: string;
  blockKeys: string[];
  text: string;
  words: number;
  boundary: ChunkBoundary;
  performance: ChunkPerformance;
  /** Planned seconds: spoken words at the narration rate and the chunk's pace, plus its inside pauses (outside CHUNK_SECONDS.natural is worth a look). */
  estimatedSec: number;
  /** What would be sent, and the checks it would pass. */
  performanceText: string;
  characters: number;
  checksPassed: boolean;
}

export interface VoicePlanView {
  scope: VoiceScope;
  description: string;
  profile: VoiceProfileView;
  strategy: PerformanceStrategy;
  chunking: ChunkingSettings;
  context: ContextSettings;
  chunks: VoicePlanChunkView[];
  estimate: VoiceEstimateView;
  coverage: AuditionCoverageView;
  unresolvedPronunciations: string[];
  /** Why generating this plan is refused, if it is. */
  blocked: string | null;
  /** The configuration the run would be made with, and the project's selection revision it was planned at (generating it at another revision is refused). */
  configuration: {
    effective: EffectiveVoiceConfig;
    provenance: ConfigProvenance;
    selectionRevision: number;
    mode: SelectionMode;
    projectOverrides: VoiceConfigOverrides;
    runOptions: VoiceConfigOverrides;
    sent: ProviderSettingValues;
    ignored: string[];
  };
}

/** One take of a chunk. */
export interface VoiceGenerationView {
  id: string;
  generation: number;
  status: VoiceGenerationStatus;
  current: boolean;
  provider: string;
  model: string;
  voiceId: string;
  /** The version's own name as it was made; `familyName` is the family's name now ("House narrator v1 (now Classic narrator)" after a rename). */
  profile: { id: string; name: string; version: number; familyId: string | null; familyName: string | null };
  /** What the take was made with: the run's configuration or the production profile, and any temporary override. */
  configuration: VoiceTakeConfigView;
  strategy: PerformanceStrategy;
  /** The A/B variant this take was made as (never made current by itself), or null. */
  variant: string | null;
  /** The text sent (derived; never the script). */
  performanceText: string | null;
  spokenText: string | null;
  prepared: PreparedNarration | null;
  directions: DirectorMark[] | null;
  audioUrl: string | null;
  mimeType: string | null;
  durationMs: number | null;
  words: TimedWord[];
  alignment: 'PROVIDER' | 'MOCK' | null;
  unmatchedWords: number;
  qa: VoiceQaFinding[];
  characters: number | null;
  cost: VoiceCostView | null;
  providerRequestId: string | null;
  error: string | null;
  note: string | null;
  decidedBy: string | null;
  decidedAt: string | null;
  createdAt: string;
  completedAt: string | null;
  mock: boolean;
}

export interface VoiceChunkView {
  id: string;
  index: number;
  sectionKey: string;
  sectionTitle: string | null;
  blockKeys: string[];
  spans: ChunkSpan[];
  text: string;
  words: number;
  boundary: ChunkBoundary;
  performance: ChunkPerformance;
  /** The script's text for these spans has changed since (a later script version). */
  stale: boolean;
  current: VoiceGenerationView | null;
  /** Every take, newest first (none is ever deleted). */
  generations: VoiceGenerationView[];
}

export interface VoiceAssemblyView {
  id: string;
  version: number;
  status: ArtifactStatus;
  totalDurationMs: number;
  complete: boolean;
  entries: AssemblyEntry[];
  timeline: NarrationTimelineEntry[];
  qa: VoiceQaFinding[];
  audioUrl: string;
  createdAt: string;
}

/** One assembly version of a run (a new one whenever a current take changes); every version stays playable. */
export interface VoiceAssemblyVersionView {
  id: string;
  version: number;
  status: ArtifactStatus;
  totalDurationMs: number;
  complete: boolean;
  audioUrl: string;
  createdAt: string;
}

export interface VoiceRunSummaryView {
  id: string;
  number: number;
  kind: VoiceRunKind;
  label: string;
  experiment: string | null;
  variant: string | null;
  scriptVersion: number;
  strategy: PerformanceStrategy;
  profile: { id: string; name: string; version: number; modelId: string; voiceId: string; familyId: string | null; familyName: string | null };
  chunkCount: number;
  /** Current takes by status. */
  takes: Partial<Record<VoiceGenerationStatus, number>>;
  durationMs: number | null;
  /** Characters sent. */
  characters: number;
  /** Estimated from the characters sent; `reported` sums the provider's own figures per name (never priced); `reestimated` when a ledger row was estimated from the provider's figure. */
  cost: { totalUsd: number; basis: CostBasis | 'MIXED' | null; reported: { name: string; quantity: number }[]; reestimated: boolean };
  /** Generated from an older script version than the approved one. */
  stale: boolean;
  createdAt: string;
}

export interface VoiceRunView extends VoiceRunSummaryView {
  scope: VoiceScope;
  /** What the run was made with (reconstructed for a run made before saved profiles). */
  configuration: VoiceRunConfig;
  /** Chunking and context used (from `configuration`). */
  settings: { chunking: ChunkingSettings; context: ContextSettings };
  notes: string | null;
  chunks: VoiceChunkView[];
  /** The latest assembly. */
  assembly: VoiceAssemblyView | null;
  /** Every assembly version, newest first. */
  assemblies: VoiceAssemblyVersionView[];
  qa: VoiceQaFinding[];
  /** "Audio generated from Script v4 — current script is v5." */
  staleNote: string | null;
  stats: { averageChunkMs: number | null; longestChunkMs: number | null; shortestChunkMs: number | null; regenerations: number; failures: number; withAlignment: number };
}

export interface VoicePronunciationView {
  id: string;
  term: string;
  kind: PronunciationTermKind;
  method: PronunciationMethod;
  pronunciation: string | null;
  status: PronunciationStatus;
  source: string;
  hint: string | null;
  notes: string | null;
  updatedBy: string | null;
  updatedAt: string;
  /** The term that replaced it ("Thijs"), when the detector no longer finds this one (an entry never decided; it no longer blocks narration). */
  withdrawn: string | null;
  /**
   * KI-993: open, though no recording of the approved script waits for it. `ruleSays`: how the voice profile's own rule
   * says it already ("Say it like “HAR-lem”"); null: no approved script says the name now. Null or absent: it is
   * decided, or a recording waits for it.
   */
  notNeeded?: { ruleSays: string | null } | null;
  /**
   * What the pronunciation pass proposed for a name it left for the owner (an episode's story or frame), while the
   * name is not approved; null or absent: the pass proposed nothing usable for it (KI-370). Where another part of the
   * episode says the name already, that way of saying it comes first (KI-993).
   */
  proposal?: PronunciationProposalView | null;
}

/**
 * KI-993: what a tap for suggestions would do for the names nobody has decided (`isUndecidedName`). Null or absent:
 * none is open, or narration cannot be made here.
 */
export interface VoiceNamesView {
  /** The names with no suggestion yet. 0: there is nothing to ask for. */
  without: number;
  /** Of those, how many one tap asks about (one call takes a batch). */
  asks: number;
  /** About what one tap costs; 0 with a practice AI. */
  estimateUsd: number;
  /** A practice AI answers: it costs nothing. */
  mock: boolean;
  /** From level L1 up the names it is sure of are decided at once; else it only suggests. */
  approves: boolean;
  /** Asked already, here or on another page, and not answered yet. */
  onItsWay: boolean;
  /** The last tap got no answer (SUGGESTIONS_FAILED). */
  failed: boolean;
  /** The names that were asked about and got nothing that can be used. */
  unanswered: string[];
}

/** What a tap for suggestions did. */
export interface SuggestedNamesView {
  /** Asked by another tap already: its answer shows on the page when it comes. */
  onItsWay: boolean;
  /** The names that have a suggestion now and wait for the owner. */
  suggested: string[];
  /** The names decided at once (level L1 and up). */
  approved: string[];
}

/** What a tap that approves several names did. */
export interface ApprovedNamesView {
  approved: number;
  /** The names somebody decided another way since the page was read: left as they are. */
  changed: string[];
}

/**
 * What is already made with a narration, so that nobody is asked to record any of it again: a story's storyboard, timed
 * on it, or the presenter's parts of an episode, rendered with it.
 */
export type NarrationKeptBy = 'STORYBOARD' | 'PRESENTER_PARTS';

/**
 * The parts of a narration whose current take says a name another way than the pronunciation list does now, as it was
 * corrected after they were recorded (KI-973): of the whole narration of the approved script, else of the run shown.
 */
export interface OldReadingsView {
  runId: string;
  run: number;
  /** MOCK voice: recording again costs nothing. */
  mock: boolean;
  /**
   * Null: nothing is made with this narration yet. Otherwise it is kept: a new take would mean making that again (the
   * storyboard's times and the video, or the presenter's parts). It is told, and never offered.
   */
  kept: NarrationKeptBy | null;
  /** `estimatedUsd`: what recording the part again would cost, about (null: no price is known). */
  parts: { chunkId: string; ref: string; terms: string[]; estimatedUsd: number | null }[];
  /** Names given as phonemes, which this voice cannot use: only an alias would change how they are said. */
  noPhonemes: string[];
}

export interface VoiceView {
  project: { id: string; slug: string; title: string; status: string };
  /** The approved script version narration is made from (null until one is approved). */
  script: { id: string; version: number } | null;
  provider: {
    name: string;
    mock: boolean;
    defaultModel: string;
    defaultVoiceId: string | null;
    storage: string;
    durableStorage: boolean;
    /** The provider's settings, for forms. */
    settings: VoiceSettingDescriptor[];
    /** Known model ids. */
    models: string[];
  };
  /** What the master language narrates with now. */
  production: VoiceProductionView;
  /** Saved profiles that can be chosen: unarchived, the configured provider and the master language. */
  library: VoiceProfileFamilyView[];
  runs: VoiceRunSummaryView[];
  run: VoiceRunView | null;
  pronunciations: VoicePronunciationView[];
  /** KI-993: suggestions for the names still to decide. */
  names?: VoiceNamesView | null;
  /** Null: every take says the names as the list does. */
  oldReadings: OldReadingsView | null;
  editorial: {
    generate: { allowed: boolean; reason: string | null };
    /**
     * `allowed`: the VOICE gate can be decided now, so the narration can be sent back. `waits` (KI-975): why it cannot
     * be approved yet all the same ("Listen first: 3 of 26 takes are approved"); null or absent: nothing to wait for.
     */
    approve: { allowed: boolean; reason: string | null; waits?: string | null };
  };
  confirmCharacters: number;
  activeJob: JobView | null;
}

/** Takes worth a listen for one reason: a guessed reading they share, or their pace. */
export interface TakesToHear {
  /** In plain words: '"1637" was read as "sixteen thirty-seven"'. */
  why: string;
  /** The chunks ("#3"). */
  refs: string[];
}

/** What "Approve all takes" did: newly approved, left for a closer listen (blocking findings), already approved, and the chunks it could not approve. */
export interface ApproveAllTakesView {
  approved: number;
  /** Current takes with a blocking finding, left for a closer listen. */
  skipped: number;
  /** Current takes that were approved before. */
  alreadyApproved: number;
  /** The run's chunks. */
  total: number;
  /** The skipped chunks ("#4"). */
  blocked: string[];
  /** Chunks with no take to approve: none yet, generating, failed or rejected ("#5"). */
  waiting: string[];
  /** Of the takes just approved, up to five to hear (KI-973): nothing wrong for certain, so none was held back. */
  listen: TakesToHear[];
  /** How many more of them have such a reason. */
  listenMore: number;
}

/** A voice run in brief, as a project's next step names it. */
export interface NarrationRunView {
  id: string;
  number: number;
  kind: VoiceRunKind;
  label: string;
  /** The comparison variant it was made as ("C expressive"), or null. */
  variant: string | null;
  /** Its current takes approved, of its chunks. */
  takes: { approved: number; total: number };
  /** Its latest assembly's length (null: not assembled yet). */
  durationMs: number | null;
  /** Narrates another script version than the approved one. */
  stale: boolean;
  /**
   * KI-973: how many of its parts still say a name the old way, though every take is approved: the narration cannot be
   * approved until they are recorded again. Only for the `full` run while it waits for that approval; absent: none.
   */
  oldNames?: number;
}

/** KI-993: about what trying one stopped recording again costs, where the voice stage's own rule can tell. */
export interface VoiceRetryView {
  /** The stopped job (VOICE, failed or cancelled). */
  jobId: string;
  /** The parts a Retry records: only those the job had not recorded yet. 0: none is left to ask for. */
  parts: number;
  /**
   * What those parts cost at the voice's price for them, rounded up to a cent. Not a limit: a name respelled longer
   * before the Retry, or a server restart in the middle of a part, adds to it.
   */
  aboutUsd: number;
  /** A MOCK voice records them: it costs nothing. */
  mock: boolean;
}

/** A project's narration in brief, for its next step. */
export interface NarrationSummaryView {
  /** Voice runs made (of any script version). */
  runs: number;
  /** The run a next step refers to unless another is named, and why (see chosenRun). */
  chosen: (NarrationRunView & { reason: ChosenRunReason }) | null;
  /** The newest full run of the approved script: the narration the VOICE gate approves. */
  full: NarrationRunView | null;
  /** KI-993: its stopped recordings a Retry can still take up, with what each costs (absent: none, or not known). */
  retries?: VoiceRetryView[];
}

/**
 * The narration timeline of a run's latest assembly, as the storyboard reads
 * it: once real narration exists, this clock is authoritative, not the
 * script's estimated runtime.
 */
export interface NarrationTimelineView {
  run: number;
  scriptVersion: number;
  assembly: number;
  /** The rows behind the numbers, so a reader links by id (absent where a reader does not fill them in). */
  assemblyId?: string;
  runId?: string;
  scriptId?: string;
  /** The voice profile version the run narrated with. */
  profileId?: string;
  runKind?: VoiceRunKind;
  /** The block keys the run's scope resolved to. */
  scopeBlockKeys?: string[];
  languageVersionId?: string;
  status: ArtifactStatus;
  complete: boolean;
  totalDurationMs: number;
  entries: AssemblyEntry[];
  /** Each block part, with whether its take is approved now (read when asked, not when assembled). */
  timeline: (NarrationTimelineEntry & { approved: boolean })[];
}

/** "What is being said at 02:43?" */
export interface VoiceMomentView {
  atMs: number;
  run: number;
  section: string;
  block: string;
  chunk: number;
  generation: number;
  word: string | null;
  text: string;
  between: boolean;
  startMs: number;
  endMs: number;
  /** The block part heard, as the timeline gives it: the take's audio file, timed words, performance, visual hints and approval. */
  part: NarrationTimelineView['timeline'][number];
}
