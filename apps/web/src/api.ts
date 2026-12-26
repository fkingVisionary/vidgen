import type {
  CreateChannelInput,
  ApprovalInput,
  ContentOpportunityView,
  ContentPackageView,
  CreateProjectInput,
  EnqueueJobInput,
  ExploreAnglesInput,
  GenerateScriptInput,
  HealthView,
  JobView,
  ProjectChannelGuideView,
  ProjectDetailView,
  ProjectSummaryView,
  ResearchView,
  ReviseArchitectureInput,
  ReviewScriptSectionInput,
  RefineScriptInput,
  NarrateScriptInput,
  ScriptEditorialView,
  WritingCorpusView,
  WritingExampleDecisionInput,
  WritingExampleView,
  FactCheckScriptInput,
  ReviseScriptInput,
  RewindInput,
  ScriptCompareView,
  ScriptView,
  UpdateScriptBlockInput,
  VoiceRenderPlan,
  ApproveAllTakesView,
  ApprovedNamesView,
  ApprovePronunciationsInput,
  CreateVoiceProfileFamilyInput,
  CreateVoiceRunInput,
  DecideVoiceGenerationInput,
  DuplicateVoiceProfileInput,
  NewVoiceProfileVersionInput,
  PlanVoiceRunInput,
  RegenerateVoiceInput,
  SaveRunAsProfileInput,
  UpdatePronunciationInput,
  SuggestedNamesView,
  UpdateVoiceProfileFamilyInput,
  VoiceConfigOverrides,
  VoiceExperimentInput,
  VoiceMomentView,
  VoicePlanView,
  VoiceProductionView,
  VoiceProfileHistoryView,
  VoiceProfileLibraryView,
  VoiceSelectionInput,
  VoiceView,
  StoryJobInput,
  StoryView,
  UpdateContentOpportunityInput,
  UpdateStoryCandidateInput,
  CreateVisualProfileFamilyInput,
  DuplicateVisualProfileInput,
  GenerateStoryboardInput,
  NewVisualProfileVersionInput,
  RegenerateBeatsInput,
  RestoreStoryboardInput,
  RetimeStoryboardInput,
  ShotDecisionInput,
  StoryboardDecisionInput,
  StoryboardEditInput,
  StoryboardInputsView,
  StoryboardView,
  SwitchApproachInput,
  UpdateVisualProfileFamilyInput,
  VisualCatalogView,
  VisualProductionView,
  VisualProfileHistoryView,
  VisualProfileLibraryView,
  VisualSelectionInput,
  AddGuideRuleInput,
  AnimationEstimateView,
  AnimationRenderSummaryView,
  AnimationRenderView,
  CastAssetStatus,
  CastBasis,
  ChannelGuideRef,
  ChannelStyleGuideContent,
  GuideRule,
  GuideRuleArea,
  ImportTrackInput,
  MusicClaimStatus,
  MusicSource,
  MusicTone,
  ReviewNoteStatus,
  AskJudgeInput,
  AutonomyLevel,
  JudgePanelView,
  JudgementView,
  RenderAgainRequest,
  RenderAgainView,
  SetChannelAutonomyInput,
  ScriptStyleKey,
  EraPolicy,
  IdeaBatchView,
  IdeaStatus,
  IdeaView,
  InboxView,
  VideoPackageView,
  ProductionWithJourney,
  ProductionsBoardView,
  ProductionsJourneyBoardView,
  ProgressDurationsView,
} from '@docengine/core';
import { HIDDEN_ARCHIVED_HEADER, type ChannelListItemView, type ChannelStatus, type ChannelView } from '@docengine/core';
import type { EmporiumList, EmporiumProgress } from './animation-plan.ts';
import { setDisplayCurrency } from './format.ts';

/** A channel's publishing account (GET /api/channels/:ref/connection). */
export interface ConnectionView {
  connected: boolean;
  externalChannelId: string | null;
  externalTitle: string | null;
  status: string | null;
  lastError: string | null;
  longUploads: string | null;
  connectedAt: string | null;
  configured: boolean;
}

/** A video approved for publishing at Gate 2. */
export interface PublicationView {
  id: string;
  projectId: string;
  channelId: string;
  renderId: string;
  status: string;
  privacy: string;
  title: string;
  publishAt: string | null;
  notBefore: string | null;
  externalVideoId: string | null;
  url: string | null;
  thumbnailSet: boolean;
  attempts: number;
  error: string | null;
  approvedBy: string;
  createdAt: string;
  uploadedAt: string | null;
}

/** A channel in the list (GET /api/channels). */
export interface ChannelSummaryView {
  id: string;
  slug: string;
  name: string;
  niche: string | null;
  status: string;
  /** Who decides the stage gates of its productions (projects inherit it). */
  autonomyLevel: AutonomyLevel;
  /** The voice profile the autopilot narrates its films with (null: each project's own). */
  voiceProfileFamilyId: string | null;
  /** The length its ideas are pitched at (an approved idea's project follows its format's minutes; in a channel without a guide it gets this length). */
  targetMinutesMin: number;
  targetMinutesMax: number;
  guideVersion: number | null;
  projects: number;
  characters: number;
}

/** A channel's style guide as its videos are made with it now (its newest version). */
export interface EffectiveGuideView {
  channelId: string;
  channelSlug: string;
  guideId: string;
  version: number;
  content: ChannelStyleGuideContent;
}

export interface ReviewNoteView {
  id: string;
  channelId: string;
  projectId: string | null;
  target: { kind: string; ref: string };
  text: string;
  author: string;
  status: ReviewNoteStatus;
  ruleId: string | null;
  guideId: string | null;
  resolvedBy: string | null;
  resolvedAt: string | null;
  createdAt: string;
}

/** A drawing its owner asked for again (KI-966), and what came of the last time. Absent from an older server's answer. */
export interface CastRedraw {
  asked: { note: string; at: string } | null;
  /** `refused`: the drawing service would not draw it with that note. */
  tried: { note: string; at: string; drawn: boolean; refused?: boolean } | null;
}

interface CastItem {
  id: string;
  key: string;
  name: string;
  description: string;
  status: CastAssetStatus;
  costUsd: number | null;
  redraw?: CastRedraw;
}

export interface CastLibraryView {
  channel: { id: string; slug: string; name: string };
  characters: (CastItem & { role: string; basis: CastBasis; likenessRule: string; nameLabel: boolean; genericFigure: string | null; spriteUrl: string; poses: { id: string; poseKey: string; description: string; status: CastAssetStatus; costUsd: number | null; spriteUrl: string; redraw?: CastRedraw }[] })[];
  props: (CastItem & { spriteUrl: string })[];
  sets: (CastItem & { imageUrl: string })[];
}

export interface MusicTrackView {
  id: string;
  source: MusicSource;
  sourceKey: string | null;
  title: string;
  artist: string | null;
  licence: string;
  attribution: string | null;
  originUrl: string | null;
  tones: MusicTone[];
  energy: number;
  instrumentation: string[];
  durationMs: number;
  loudnessLufs: number | null;
  enabled: boolean;
  claimStatus: MusicClaimStatus;
  assetId: string;
  url: string;
  /** Allowed by the channel's tone profile (null: no channel asked). */
  eligible: boolean | null;
  createdAt: string;
}

/** Thin typed client for the same-origin API. Provider credentials never reach the browser. */

/** A voice the configured provider offers. */
export interface VoiceOption {
  id: string;
  name: string;
  language?: string;
  description?: string;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** The answer's body (a storyboard version race carries `latestVersion`). */
    readonly body: unknown = null,
  ) {
    super(message);
  }
}

/**
 * The owner's own currency (GET /api/display), read once: every request waits for it, so no page shows a dollar
 * amount before it is known. When it cannot be read nothing extra is shown, and the next request asks again.
 */
let displayRead: Promise<void> | null = null;
function readDisplay(): Promise<void> {
  displayRead ??= fetch('/api/display')
    .then(async (res) => {
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setDisplayCurrency(await res.json());
    })
    .catch(() => {
      setDisplayCurrency(null);
      displayRead = null;
    });
  return displayRead;
}

// The cookie can switch in a second tab before the next session poll.
// Tell billing routes which account this tab is displaying. The server
// continues to derive every permission from the authenticated session.
let billingMember: string | undefined;
export function bindBillingMember(id?: string) {
  billingMember = id;
}

export async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const [res] = await Promise.all([
    fetch(path, {
      method,
      headers: {
        ...(method === 'GET' ? {} : { 'x-studio-action': '1' }),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(billingMember && path.startsWith('/api/billing') ? { 'x-studio-member': billingMember } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    path.startsWith('/api/studio/reviews') || path.startsWith('/api/billing') ? undefined : readDisplay(),
  ]);
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 401 && typeof window !== 'undefined') window.dispatchEvent(new Event('studio:unauthorized'));
    const issues = data?.issues?.map((i: { path: string; message: string }) => `${i.path}: ${i.message}`).join('; ');
    throw new ApiError(res.status, issues ? `${data.message} — ${issues}` : (data?.message ?? `HTTP ${res.status}`), data);
  }
  return data as T;
}

export const api = {
  /**
   * KI-920: to a request that carries no password the server answers /api/health with its status alone (what a monitor
   * reads). A page's own request is asked for the password like any other; a browser that does not say a request is the
   * page's own can still be handed the short answer once. That is a read that failed and is tried again, never "the
   * database is down": the pages read the details as always there.
   */
  health: async () => {
    const h = await request<HealthView>('GET', '/api/health');
    if (!h || typeof h !== 'object' || !('database' in h)) throw new Error('The server answered without its details. Trying again.');
    return h;
  },
  projects: () => request<ProjectSummaryView[]>('GET', '/api/projects'),
  project: (id: string) => request<ProjectDetailView>('GET', `/api/projects/${encodeURIComponent(id)}`),
  createProject: (input: CreateProjectInput) => request<ProjectDetailView>('POST', '/api/projects', input),
  enqueueJob: (id: string, input: EnqueueJobInput) => request<JobView>('POST', `/api/projects/${id}/jobs`, input),
  approve: (id: string, input: ApprovalInput) => request<ProjectDetailView>('POST', `/api/projects/${id}/approvals`, input),
  rewind: (id: string, input: RewindInput) => request<ProjectDetailView>('POST', `/api/projects/${id}/rewind`, input),
  retryJob: (jobId: string) => request<JobView>('POST', `/api/jobs/${jobId}/retry`),
  research: (id: string, version?: number) =>
    request<ResearchView>('GET', `/api/projects/${encodeURIComponent(id)}/research${version ? `?version=${version}` : ''}`),
  story: (id: string, v: { pack?: number; architecture?: number; exploration?: number } = {}) => {
    const q = new URLSearchParams();
    if (v.pack) q.set('pack', String(v.pack));
    if (v.architecture) q.set('architecture', String(v.architecture));
    if (v.exploration) q.set('exploration', String(v.exploration));
    return request<StoryView>('GET', `/api/projects/${encodeURIComponent(id)}/story${q.size ? `?${q}` : ''}`);
  },
  updateCandidate: (candidateId: string, input: UpdateStoryCandidateInput) => request<StoryView>('PATCH', `/api/story-candidates/${candidateId}`, input),
  mineStory: (id: string, notes?: string) => request<JobView>('POST', `/api/projects/${id}/story/mine`, notes ? { notes } : {}),
  buildArchitecture: (id: string, input: StoryJobInput = {}) => request<JobView>('POST', `/api/projects/${id}/story/architecture`, input),
  /** Reconsider an architecture version: a new version is built from the editor's brief; every version is kept. */
  reviseArchitecture: (id: string, input: Omit<ReviseArchitectureInput, 'aspects'> & { aspects?: ReviseArchitectureInput['aspects'] }) =>
    request<JobView>('POST', `/api/projects/${id}/story/architecture/revise`, input),
  /** Explore 2–3 alternative angles from the story pack (nothing is committed). */
  exploreAngles: (id: string, input: Partial<ExploreAnglesInput>) => request<JobView>('POST', `/api/projects/${id}/story/angles`, input),
  reorderSelection: (id: string, candidateIds: string[]) => request<StoryView>('PUT', `/api/projects/${id}/story/selection-order`, { candidateIds }),
  updateOpportunity: (opportunityId: string, input: UpdateContentOpportunityInput) => request<ContentOpportunityView>('PATCH', `/api/content-opportunities/${opportunityId}`, input),
  script: (id: string, version?: number) => request<ScriptView>('GET', `/api/projects/${encodeURIComponent(id)}/script${version ? `?version=${version}` : ''}`),
  /** Write a script draft from the approved architecture. */
  generateScript: (id: string, input: GenerateScriptInput = {}) => request<JobView>('POST', `/api/projects/${id}/script`, input),
  /** Rewrite chosen sections (or the whole script) of a version from a brief: a new version, every version kept. */
  reviseScript: (id: string, input: ReviseScriptInput) => request<JobView>('POST', `/api/projects/${id}/script/revise`, input),
  refineScript: (id: string, input: RefineScriptInput) => request<JobView>('POST', `/api/projects/${id}/script/refine`, input),
  /** Fact-check a version again as it stands (the fact checker only): a new version. */
  factCheckScript: (id: string, input: FactCheckScriptInput) => request<JobView>('POST', `/api/projects/${id}/script/fact-check`, input),
  /** The Human Narration Pass on a version (Writing Engine 2): a new version, the base kept. */
  narrateScript: (id: string, input: NarrateScriptInput) => request<JobView>('POST', `/api/projects/${id}/script/narrate`, input),
  /** A version through the writing engine: its narration pass, diagnostics, change report against its base, semantic layers. */
  scriptEditorial: (id: string, version: number) => request<ScriptEditorialView>('GET', `/api/projects/${encodeURIComponent(id)}/script/versions/${version}/editorial`),
  /** The house-style corpus: style bible, rubric, AI-pattern glossary, examples, house candidates. */
  writingCorpus: () => request<WritingCorpusView>('GET', '/api/writing/corpus'),
  proposeHouseCandidates: (id: string, version: number) => request<{ proposed: number; created: number; corpus: WritingCorpusView }>('POST', `/api/projects/${id}/script/versions/${version}/house-candidates`, {}),
  decideWritingExample: (exampleId: string, input: WritingExampleDecisionInput) => request<WritingExampleView>('POST', `/api/writing/examples/${exampleId}/decision`, input),
  restoreScript: (id: string, version: number) => request<ScriptView>('POST', `/api/projects/${id}/script/restore`, { version }),
  compareScripts: (id: string, a: number, b: number) => request<ScriptCompareView>('GET', `/api/projects/${encodeURIComponent(id)}/script/compare?a=${a}&b=${b}`),
  voicePlan: (id: string, version?: number) => request<VoiceRenderPlan>('GET', `/api/projects/${encodeURIComponent(id)}/script/voice-plan${version ? `?version=${version}` : ''}`),
  updateScriptBlock: (blockId: string, input: UpdateScriptBlockInput) => request<ScriptView>('PATCH', `/api/script-blocks/${blockId}`, input),
  reorderScriptBlocks: (sectionId: string, blockIds: string[]) => request<ScriptView>('PUT', `/api/script-sections/${sectionId}/order`, { blockIds }),
  reviewScriptSection: (sectionId: string, input: ReviewScriptSectionInput) => request<ScriptView>('PATCH', `/api/script-sections/${sectionId}`, input),
  /** Narration: the Voice page's read model (?run=N selects a run). */
  voice: (id: string, run?: number) => request<VoiceView>('GET', `/api/projects/${encodeURIComponent(id)}/voice${run ? `?run=${run}` : ''}`),
  /** What a voice run would generate and cost (nothing is generated). */
  voiceRunPlan: (id: string, input: PlanVoiceRunInput) => request<VoicePlanView>('POST', `/api/projects/${id}/voice/plan`, input),
  createVoiceRun: (id: string, input: CreateVoiceRunInput) => request<{ job: JobView; run: number }>('POST', `/api/projects/${id}/voice/runs`, input),
  createVoiceExperiment: (id: string, input: VoiceExperimentInput) => request<{ job: JobView; runs: number[] }>('POST', `/api/projects/${id}/voice/experiments`, input),
  regenerateVoice: (runId: string, input: RegenerateVoiceInput) => request<{ job: JobView; takes: number }>('POST', `/api/voice/runs/${runId}/regenerate`, input),
  approveAllTakes: (runId: string) => request<ApproveAllTakesView>('POST', `/api/voice/runs/${runId}/approve-all`),
  decideTake: (generationId: string, input: DecideVoiceGenerationInput) => request<{ runId: string }>('POST', `/api/voice/generations/${generationId}/decision`, input),
  updatePronunciation: (id: string, input: UpdatePronunciationInput) => request<{ ok: true }>('PATCH', `/api/voice/pronunciations/${id}`, input),
  /** Ask how the names nobody has decided are said (one small paid call, KI-993). */
  suggestNames: (id: string) =>
    request<SuggestedNamesView>('POST', `/api/projects/${encodeURIComponent(id)}/voice/pronunciations/suggest`),
  /** Approve several names at once, each as the page shows it (KI-993). */
  approveNames: (id: string, input: ApprovePronunciationsInput) =>
    request<ApprovedNamesView>('POST', `/api/projects/${encodeURIComponent(id)}/voice/pronunciations/approve`, input),
  /** The voices the configured provider offers (for a profile's voice). */
  voices: () => request<VoiceOption[]>('GET', '/api/voice/voices'),
  /** The saved voice profile library (global), with the configured provider's settings for forms; archived profiles too when asked. */
  voiceProfiles: (archived = false) => request<VoiceProfileLibraryView>('GET', `/api/voice/profiles${archived ? '?archived=true' : ''}`),
  /** A saved profile and every version, newest first. */
  voiceProfile: (familyId: string) => request<VoiceProfileHistoryView>('GET', `/api/voice/profiles/${familyId}`),
  /** A new saved profile (its v1). */
  createVoiceProfileFamily: (input: CreateVoiceProfileFamilyInput) => request<VoiceProfileHistoryView>('POST', '/api/voice/profiles', input),
  /** Rename, describe, archive or unarchive a profile, or make it the library default (its versions are not touched). */
  updateVoiceProfileFamily: (familyId: string, input: UpdateVoiceProfileFamilyInput) => request<VoiceProfileHistoryView>('PATCH', `/api/voice/profiles/${familyId}`, input),
  /** An edit: always a new version (runs and takes keep the version they used). */
  newVoiceProfileVersion: (familyId: string, input: NewVoiceProfileVersionInput) => request<VoiceProfileHistoryView>('POST', `/api/voice/profiles/${familyId}/versions`, input),
  duplicateVoiceProfile: (familyId: string, input: DuplicateVoiceProfileInput) => request<VoiceProfileHistoryView>('POST', `/api/voice/profiles/${familyId}/duplicate`, input),
  /** A run's configuration (or one of its takes') saved as a profile. */
  saveRunAsProfile: (runId: string, input: SaveRunAsProfileInput) =>
    request<{ profile: VoiceProfileHistoryView; production: VoiceProductionView | null; clearedOverrides: VoiceConfigOverrides | null }>('POST', `/api/voice/runs/${runId}/save-profile`, input),
  /** What a project's language version narrates with now (the master language by default). */
  voiceSelection: (id: string, language?: string) => request<VoiceProductionView>('GET', `/api/projects/${encodeURIComponent(id)}/voice/selection${language ? `?language=${encodeURIComponent(language)}` : ''}`),
  /** Choose the production profile and the project's overrides, at the revision shown (another revision is refused with 409). */
  setVoiceSelection: (id: string, input: VoiceSelectionInput) => request<VoiceProductionView>('PUT', `/api/projects/${id}/voice/selection`, input),
  voiceMoment: (id: string, run: number, at: string) => request<VoiceMomentView>('GET', `/api/projects/${encodeURIComponent(id)}/voice/moment?run=${run}&at=${encodeURIComponent(at)}`),
  /** The Storyboard page's read model: every version, one in full (the newest, or ?v=N), what can be done, the running job. */
  storyboard: (id: string, version?: number) => request<StoryboardView>('GET', `/api/projects/${encodeURIComponent(id)}/storyboard${version ? `?v=${version}` : ''}`),
  /** What a new storyboard would be planned from: the approved script, the voice runs and assemblies, the visual profile, the ceiling. */
  storyboardInputs: (id: string) => request<StoryboardInputsView>('GET', `/api/projects/${encodeURIComponent(id)}/storyboard/inputs`),
  /** Plan a storyboard (a paid planning job, confirmed by the request): a preview, or the phase job. */
  generateStoryboard: (id: string, input: GenerateStoryboardInput) => request<{ job: JobView; kind: 'PREVIEW' | 'PHASE'; assemblyId: string }>('POST', `/api/projects/${id}/storyboard/generate`, input),
  /** Re-plan chosen beats of the newest version (a paid planning job); the rest is copied. */
  regenerateBeats: (storyboardId: string, input: RegenerateBeatsInput) => request<{ job: JobView }>('POST', `/api/storyboards/${storyboardId}/regenerate-beats`, input),
  /** Plan another approach (a paid planning job): only the beats whose treatment changes are re-planned. */
  switchApproach: (storyboardId: string, input: SwitchApproachInput) => request<{ job: JobView }>('POST', `/api/storyboards/${storyboardId}/approach`, input),
  /** A person's edits of a version: the page at the new version (409 with `latestVersion` when another was saved since). */
  editStoryboard: (storyboardId: string, input: StoryboardEditInput) => request<StoryboardView>('POST', `/api/storyboards/${storyboardId}/edits`, input),
  /** The same plan on another assembly of its voice run: the page at the new version (no model call). */
  retimeStoryboard: (storyboardId: string, input: RetimeStoryboardInput) => request<StoryboardView>('POST', `/api/storyboards/${storyboardId}/retime`, input),
  /** An older version copied as the newest: the page at the new version (the history is kept). */
  restoreStoryboard: (storyboardId: string, input: RestoreStoryboardInput) => request<StoryboardView>('POST', `/api/storyboards/${storyboardId}/restore`, input),
  /** A version-level decision (a whole-script version under review goes through the STORYBOARD gate). */
  decideStoryboard: (storyboardId: string, input: StoryboardDecisionInput) => request<StoryboardView>('POST', `/api/storyboards/${storyboardId}/decision`, input),
  /** A decision on one shot (CLEARED withdraws it); the version's content is unchanged. */
  decideShot: (shotId: string, input: ShotDecisionInput) => request<StoryboardView>('POST', `/api/shots/${shotId}/decision`, input),
  /** The visual catalog forecasts are priced from: cards, models and rates with their sources (nothing is called or bought). */
  visualCatalog: () => request<VisualCatalogView>('GET', '/api/visual/catalog'),
  /** The visual profile library (archived profiles too when asked); the presets are made at its first use. */
  visualProfiles: (archived = false) => request<VisualProfileLibraryView>('GET', `/api/visual/profiles${archived ? '?archived=true' : ''}`),
  /** A visual profile and every version, newest first. */
  visualProfile: (familyId: string) => request<VisualProfileHistoryView>('GET', `/api/visual/profiles/${familyId}`),
  createVisualProfileFamily: (input: CreateVisualProfileFamilyInput) => request<VisualProfileHistoryView>('POST', '/api/visual/profiles', input),
  /** Rename, describe, archive or unarchive a visual profile, or make it the library default (its versions are not touched). */
  updateVisualProfileFamily: (familyId: string, input: UpdateVisualProfileFamilyInput) => request<VisualProfileHistoryView>('PATCH', `/api/visual/profiles/${familyId}`, input),
  /** An edit: always a new version (storyboards keep the version they used). */
  newVisualProfileVersion: (familyId: string, input: NewVisualProfileVersionInput) => request<VisualProfileHistoryView>('POST', `/api/visual/profiles/${familyId}/versions`, input),
  duplicateVisualProfile: (familyId: string, input: DuplicateVisualProfileInput) => request<VisualProfileHistoryView>('POST', `/api/visual/profiles/${familyId}/duplicate`, input),
  /** What the project's storyboards are planned with now. */
  visualSelection: (id: string) => request<VisualProductionView>('GET', `/api/projects/${encodeURIComponent(id)}/visual/selection`),
  /** Choose the project's visual profile and overrides, at the revision shown (another revision is refused with 409). */
  setVisualSelection: (id: string, input: VisualSelectionInput) => request<VisualProductionView>('PUT', `/api/projects/${id}/visual/selection`, input),
  /** What a content package request would contain (read only; nothing is generated). */
  contentPackage: (id: string, input: { documentary?: boolean; shorts?: number | 'all'; languages?: string[] }) => request<ContentPackageView>('POST', `/api/projects/${id}/content-package`, input),
  // ── Animation ────────────────────────────────────────────────────────────
  /** What a render of an approved version would cost, and why it would be refused now (default: the newest approved version). */
  animationEstimate: (id: string, storyboardId?: string) => request<AnimationEstimateView>('GET', `/api/projects/${encodeURIComponent(id)}/animation/estimate${storyboardId ? `?storyboardId=${storyboardId}` : ''}`),
  /** Render an approved version (a paid side job, confirmed with the estimate shown and the most it may spend). */
  chooseLook: (id: string, look: 'MODERN' | 'PERIOD' | null) => request<{ projectId: string; look: 'MODERN' | 'PERIOD' | null }>('PUT', `/api/projects/${id}/animation/look`, { look }),
  startRender: (id: string, input: RenderAgainRequest) => request<{ render: AnimationRenderView; job: JobView }>('POST', `/api/projects/${id}/animation/renders`, input),
  /** KI-984: what a "Fix this" says before it is sent (`renderId`: about that finished video, not the newest). It reads only. */
  renderAgain: (id: string, renderId?: string) =>
    request<RenderAgainView>('GET', `/api/projects/${encodeURIComponent(id)}/animation/again${renderId ? `?render=${encodeURIComponent(renderId)}` : ''}`),
  /** The project's newest renders, each without its report: `render` reads the one that is shown. */
  renders: (id: string) => request<AnimationRenderSummaryView[]>('GET', `/api/projects/${encodeURIComponent(id)}/animation/renders`),
  render: (renderId: string) => request<AnimationRenderView>('GET', `/api/animation/renders/${encodeURIComponent(renderId)}`),
  /** A review note on a render: stored on the project's channel, to become a rule or be dismissed. */
  addRenderNote: (renderId: string, text: string) => request<ReviewNoteView>('POST', `/api/animation/renders/${renderId}/notes`, { text }),
  noteToRule: (noteId: string, input: { area: GuideRuleArea; text?: string }) => request<{ note: ReviewNoteView; rule: GuideRule; guide: EffectiveGuideView }>('POST', `/api/review-notes/${noteId}/rule`, input),
  dismissNote: (noteId: string) => request<ReviewNoteView>('POST', `/api/review-notes/${noteId}/dismiss`),
  /** Put the project in a channel (pinned to its newest guide version; 409 once the project has a script and the channel would change). */
  setProjectChannel: (id: string, channel: string | null) => request<{ projectId: string; channel: { id: string; slug: string; name: string } | null; guide: ChannelGuideRef | null }>('PUT', `/api/projects/${id}/channel`, { channel }),
  /** The project's channel guide versions: pinned, read, the channel's newest, and whether adopting would change anything. */
  projectChannelGuide: (id: string) => request<ProjectChannelGuideView>('GET', `/api/projects/${encodeURIComponent(id)}/channel-guide`),
  /** Move the project to its channel's newest guide version. */
  adoptChannelGuide: (id: string) => request<ProjectChannelGuideView>('POST', `/api/projects/${encodeURIComponent(id)}/channel-guide/adopt`),
  channels: () => request<ChannelSummaryView[]>('GET', '/api/channels'),
  /** A new channel: its first guide version, the profile's creative fields all stated (validated by the server). */
  createChannel: (input: CreateChannelInput) => request<EffectiveGuideView>('POST', '/api/channels', input),
  channelGuide: (ref: string) => request<EffectiveGuideView>('GET', `/api/channels/${encodeURIComponent(ref)}/guide`),
  inbox: () => request<InboxView>('GET', '/api/inbox'),
  connection: (ref: string) => request<ConnectionView>('GET', `/api/channels/${encodeURIComponent(ref)}/connection`),
  disconnect: (ref: string) => request<void>('DELETE', `/api/channels/${encodeURIComponent(ref)}/connection`),
  publish: (projectId: string, input: { title?: string; privacy: 'public' | 'unlisted' | 'private'; publishAt?: string }) => request<PublicationView>('POST', `/api/projects/${projectId}/publish`, input),
  publications: (projectId?: string) => request<PublicationView[]>('GET', `/api/publications${projectId ? `?projectId=${projectId}` : ''}`),
  packageVideo: (projectId: string) => request<VideoPackageView>('POST', `/api/projects/${projectId}/package`, {}),
  chooseTitle: (packageId: string, title: string) => request<VideoPackageView>('PUT', `/api/packages/${packageId}/title`, { title }),
  chooseThumbnail: (packageId: string, layout: string) => request<VideoPackageView>('PUT', `/api/packages/${packageId}/thumbnail`, { layout }),
  ideas: (q: { channel?: string; status?: IdeaStatus } = {}) => request<IdeaView[]>('GET', `/api/ideas?${new URLSearchParams(Object.entries(q).filter(([, v]) => v) as [string, string][]).toString()}`),
  generateIdeas: (ref: string, count = 5) => request<IdeaBatchView>('POST', `/api/channels/${encodeURIComponent(ref)}/ideas/generate`, { count }),
  ideaBatch: (id: string) => request<IdeaBatchView>('GET', `/api/idea-batches/${id}`),
  decideIdea: (id: string, input: { decision: 'APPROVE' | 'DENY'; reason?: string }) => request<IdeaView>('POST', `/api/ideas/${id}/decision`, input),
  setChannelLength: (ref: string, input: { targetMinutesMin: number; targetMinutesMax: number }) => request<{ slug: string; targetMinutesMin: number; targetMinutesMax: number }>('PUT', `/api/channels/${encodeURIComponent(ref)}/length`, input),
  setScriptStyle: (ref: string, style: ScriptStyleKey) => request<EffectiveGuideView>('PUT', `/api/channels/${encodeURIComponent(ref)}/guide/script-style`, { style }),
  /** The channel's story eras (ERA-1): a new guide version; null takes the setting off. */
  setChannelEra: (ref: string, era: EraPolicy | null) => request<EffectiveGuideView>('PUT', `/api/channels/${encodeURIComponent(ref)}/guide/era`, { era }),
  addGuideRule: (ref: string, input: AddGuideRuleInput) => request<{ guide: EffectiveGuideView; rule: GuideRule }>('POST', `/api/channels/${encodeURIComponent(ref)}/guide/rules`, input),
  reviewNotes: (ref: string, all = false) => request<ReviewNoteView[]>('GET', `/api/channels/${encodeURIComponent(ref)}/review-notes${all ? '?all=true' : ''}`),
  cast: (ref: string) => request<CastLibraryView>('GET', `/api/channels/${encodeURIComponent(ref)}/cast`),
  /** Asks for a drawing to be made again by the next render that uses it, told the note (null: keep it after all). */
  redrawCast: (ref: string, input: { kind: 'character' | 'pose' | 'prop' | 'set'; id: string; note: string | null }) => request<{ name: string }>('POST', `/api/channels/${encodeURIComponent(ref)}/cast/redraw`, input),
  /** The music library (with a channel: whether its tone profile allows each track). */
  tracks: (channel?: string) => request<MusicTrackView[]>('GET', `/api/music/tracks${channel ? `?channel=${encodeURIComponent(channel)}` : ''}`),
  /**
   * Upload one track: the audio file itself as the body, its licence fields and tags as ?meta=. Sent with
   * XMLHttpRequest so a long WAV from a phone shows how much has gone (`onProgress`: 0 to 1).
   */
  uploadTrack: (file: Blob, contentType: string, meta: ImportTrackInput, onProgress?: (sent: number) => void) =>
    new Promise<{ track: MusicTrackView; created: boolean }>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `/api/music/tracks?meta=${encodeURIComponent(JSON.stringify(meta))}`);
      xhr.setRequestHeader('content-type', contentType);
      // KI-917: every write says it comes from the studio's own page (the header request() sends).
      xhr.setRequestHeader('x-studio-action', '1');
      xhr.responseType = 'text';
      if (onProgress) xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
      xhr.onload = () => {
        let data: { message?: string } | null = null;
        try {
          data = JSON.parse(xhr.responseText);
        } catch {
          data = null;
        }
        if (xhr.status >= 200 && xhr.status < 300) resolve(data as unknown as { track: MusicTrackView; created: boolean });
        else reject(new ApiError(xhr.status, data?.message ?? (xhr.status === 413 ? 'The file is larger than the server takes' : `HTTP ${xhr.status}`), data));
      };
      xhr.onerror = () => reject(new ApiError(0, 'The upload did not reach the server: the connection dropped. Try again, on Wi-Fi if you can.'));
      xhr.send(file);
    }),
  /** The Emporium's tracks for the upload's pick list (with a channel: whether its tone profile allows each). */
  emporiumTracks: (channel?: string) => request<EmporiumList>('GET', `/api/music/emporium/tracks${channel ? `?channel=${encodeURIComponent(channel)}` : ''}`),
  // ── The Judge and the autopilot ──────────────────────────────────────────
  /** A channel's autonomy level (L0 manual, L1 two gates) and the voice profile the autopilot narrates with. */
  setChannelAutonomy: (ref: string, input: SetChannelAutonomyInput) => request<{ id: string; slug: string; autonomyLevel: AutonomyLevel; voiceProfileFamilyId: string | null; projects: number }>('PUT', `/api/channels/${encodeURIComponent(ref)}/autonomy`, input),
  /** A project's Judge panel: the autopilot's state, judgements and actions. */
  judgePanel: (id: string) => request<JudgePanelView>('GET', `/api/projects/${encodeURIComponent(id)}/judge`),
  /** The Judge's opinion on the gate the project is at (advice: one paid model call unless the pre-checks decide). */
  askJudge: (id: string, input: AskJudgeInput = {}) => request<{ judgement: JudgementView; panel: JudgePanelView }>('POST', `/api/projects/${encodeURIComponent(id)}/judge`, input),
  /** The Judge's opinion on one finished render (advice only, whatever the level and the kill switch). */
  askJudgeAboutRender: (renderId: string) => request<{ judgement: JudgementView; panel: JudgePanelView }>('POST', `/api/animation/renders/${encodeURIComponent(renderId)}/judge`),
  /** Let the autopilot look at the project now. */
  runAutopilot: (id: string) => request<JudgePanelView>('POST', `/api/projects/${encodeURIComponent(id)}/autopilot/run`),
  emporium: () => request<EmporiumProgress>('GET', '/api/music/emporium/import'),
  importEmporium: () => request<EmporiumProgress>('POST', '/api/music/emporium/import'),
  // ── The brand board ──────────────────────────────────────────────────────
  /** A channel's brand set, read-only: its files by group with their approval, its colours, fonts and tagline. */
  channelBrand: (ref: string) => request<import('@docengine/core').ChannelBrandView>('GET', `/api/channels/${encodeURIComponent(ref)}/brand`),
  /** COSTUME-2: the owner approves or removes a topic costume, or approves every one waiting. */
  decideCostume: (ref: string, key: string, decision: 'approve' | 'remove') =>
    request<import('@docengine/core').ChannelBrandView>('POST', `/api/channels/${encodeURIComponent(ref)}/brand/costumes/${encodeURIComponent(key)}/${decision}`),
  approveAllCostumes: (ref: string) => request<import('@docengine/core').ChannelBrandView>('POST', `/api/channels/${encodeURIComponent(ref)}/brand/costumes/approve-all`),
  // ── Modern samples (MODERN-1): a person and a place of today in the channel's style ──
  modernAnchors: (ref: string) => request<import('@docengine/core').ModernAnchorsPage>('GET', `/api/channels/${encodeURIComponent(ref)}/modern-anchors`),
  /** Draws a new set of samples in the background (a few cents). */
  drawModernAnchors: (ref: string) => request<import('@docengine/core').ModernAnchorsPage>('POST', `/api/channels/${encodeURIComponent(ref)}/modern-anchors/draw`),
  /** The owner's pick: one person and one place become the modern samples (a new guide version). */
  pickModernAnchors: (ref: string, pick: { character: string; set: string }) => request<import('@docengine/core').ModernAnchorsPickedView>('PUT', `/api/channels/${encodeURIComponent(ref)}/modern-anchors`, pick),
  // ── Progress: where each video is, how far along, who has it, since when, at what cost ──
  /** The board: every film with its progress, in the board's order, with the counts (how many need you) and the same per channel. */
  productions: (q: { channel?: string; view?: ProductionsBoardView['view']; archived?: boolean; internal?: boolean; limit?: number } = {}) =>
    request<ProductionsJourneyBoardView>('GET', `/api/productions?${new URLSearchParams(Object.entries(q).filter(([, v]) => v !== undefined && v !== false).map(([k, v]) => [k, String(v)])).toString()}`),
  /** One film's progress, with each step's start and end. */
  projectProgress: (id: string) => request<ProductionWithJourney>('GET', `/api/projects/${encodeURIComponent(id)}/progress`),
  /** Where the estimates come from: the measured run times, and the seeds still in use (marked as seeds). */
  progressDurations: (channel?: string) => request<ProgressDurationsView>('GET', `/api/progress/durations${channel ? `?channel=${encodeURIComponent(channel)}` : ''}`),
};

// ── Channel lifecycle and archived films (dashboard package S2) ─────────────
// Appended: nothing above this line was changed but the import. `api.channels` and `api.projects` above return the default lists
// (no archived or internal channel, no archived film); the calls below read the same lists with what they left out.

/** A list, and how many archived entries the server left out of it (0 when they were asked for). */
export interface ListWithHidden<T> {
  items: T[];
  hiddenArchived: number;
}

async function listWithHidden<T>(path: string): Promise<ListWithHidden<T>> {
  const res = await fetch(path);
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, data?.message ?? `HTTP ${res.status}`, data);
  return { items: data as T[], hiddenArchived: Number(res.headers.get(HIDDEN_ARCHIVED_HEADER) ?? 0) || 0 };
}

export const lifecycleApi = {
  /** The owner's channels: never an internal one; the archived ones only when asked for. */
  channels: (archived = false) => listWithHidden<ChannelListItemView>(`/api/channels${archived ? '?include=archived' : ''}`),
  /** One channel, whatever its status: its status changes and what would refuse an archive now. */
  channel: (ref: string) => request<ChannelView>('GET', `/api/channels/${encodeURIComponent(ref)}`),
  /** Pause, resume, archive or bring back a channel (every change leaves it at autonomy L0). */
  setChannelStatus: (ref: string, input: { status: ChannelStatus; reason?: string; foldedInto?: string; restoreLevel?: true }) => request<ChannelView>('PUT', `/api/channels/${encodeURIComponent(ref)}/status`, input),
  /** The projects; archived films only when asked for. */
  projects: (archived = false) => listWithHidden<ProjectSummaryView>(`/api/projects${archived ? '?include=archived' : ''}`),
  /** Archive a film: it starts nothing and leaves the lists until it is brought back. */
  archiveProject: (id: string, reason: string) => request<ProjectDetailView>('POST', `/api/projects/${encodeURIComponent(id)}/archive`, { reason }),
  /** Bring an archived film back. */
  unarchiveProject: (id: string, reason?: string) => request<ProjectDetailView>('POST', `/api/projects/${encodeURIComponent(id)}/unarchive`, reason ? { reason } : {}),
};

// ── The "Needs you" queue and the activity feed (dashboard package S5) ─────
// Appended: nothing above this line was changed. The queue itself comes with `api.inbox` (its `cards` and `attention`).

export const attentionApi = {
  /** A card's call: the path its action names (Retry of the job that failed a film), POSTed as it is. */
  call: (post: string) => request<unknown>('POST', post),
  /** The badge's count alone (the queue's summary, no cards): what every page polls. */
  count: () => request<import('@docengine/core').AttentionSummary>('GET', '/api/inbox/count'),
  /** The activity feed, newest first: one page, and `next` to pass as `before` for the older one. */
  activity: (q: { channel?: string; since?: string; kinds?: readonly import('@docengine/core').ActivityKind[]; before?: string; limit?: number } = {}) => {
    const params = new URLSearchParams();
    if (q.channel) params.set('channel', q.channel);
    if (q.since) params.set('since', q.since);
    if (q.kinds && q.kinds.length > 0) params.set('kinds', q.kinds.join(','));
    if (q.before) params.set('before', q.before);
    if (q.limit) params.set('limit', String(q.limit));
    const query = params.toString();
    return request<import('@docengine/core').ActivityView>('GET', `/api/activity${query ? `?${query}` : ''}`);
  },
};

// ── Anthology episodes: the New video sheet and the episode's page (V3) ────
// Appended: nothing above this line was changed. Every route is behind EPISODES_ENABLED; while it is off each answers
// a plain 404 ("Episodes are switched off"), which `episodesOff` tells apart from a missing episode.

/** The plain 404 every episode route answers while episodes are switched off. */
export const EPISODES_OFF = 'Episodes are switched off';
export const episodesOff = (err: unknown) => err instanceof ApiError && err.status === 404 && err.message === EPISODES_OFF;

/** The episode the pitch made (201), and its page. */
export interface StartedEpisode {
  id: string;
  status: string;
  storiesTarget: number;
  href: string;
}

export const episodesApi = {
  /** Whether the channel can start an episode now, and what the sheet offers for it (its story counts, or its film's length and cap). */
  readiness: (ref: string) => request<import('@docengine/core').EpisodeReadinessView>('GET', `/api/channels/${encodeURIComponent(ref)}/episodes/readiness`),
  /** Starts an episode: the Director queues its pitch job (the one thing that spends). */
  pitch: (ref: string, input: import('@docengine/core').EpisodePitchInput & { suggest?: number }) => request<StartedEpisode>('POST', `/api/channels/${encodeURIComponent(ref)}/episodes/pitch`, input),
  /** The episodes, open ones first (`open`: only them). Empty while episodes are switched off. */
  list: async (open = false): Promise<import('@docengine/core').EpisodeSummaryView[]> => {
    try {
      return (await request<{ items: import('@docengine/core').EpisodeSummaryView[] }>('GET', `/api/episodes${open ? '?open=true' : ''}`)).items;
    } catch (err) {
      if (episodesOff(err)) return [];
      throw err;
    }
  },
  /** One episode, as its page shows it. */
  episode: (id: string) => request<import('@docengine/core').EpisodePageView>('GET', `/api/episodes/${encodeURIComponent(id)}`),
  /** Gate 1: approve with the picked stories first, or turn them down with a reason. */
  decide: (id: string, input: import('@docengine/core').EpisodeDecisionInput) => request<{ status: string; ownerDecision?: import('@docengine/core').DecisionRef | null }>('POST', `/api/episodes/${encodeURIComponent(id)}/decision`, input),
  /** The owner's answer to the open hold: one of the choices it offers. */
  resume: (id: string, input: import('@docengine/core').EpisodeResumeInput) => request<{ status: string }>('POST', `/api/episodes/${encodeURIComponent(id)}/resume`, input),
  /** Stops the episode (KI-367): its queued work is cancelled, running work finishes. A 409 says why not in plain words. */
  cancel: (id: string, input: import('@docengine/core').EpisodeCancelInput) => request<{ status: string; cancelledJobs: number; runningJobs: number; spentUsd: number }>('POST', `/api/episodes/${encodeURIComponent(id)}/cancel`, input),
  /** Changes the episode's budget (BUDGET-1): raised, or lowered as far as what it has committed. A 409 says why not in plain words. */
  setCap: (id: string, input: import('@docengine/core').EpisodeCapInput) => request<import('@docengine/core').EpisodeCapChange>('POST', `/api/episodes/${encodeURIComponent(id)}/cap`, input),
  /** "Suggest more" while the stories wait for the owner: one more pitch for `count` (1 to 8) stories. 202; a 409 says why not in plain words. */
  suggest: (id: string, input: { count: number; note?: string }) => request<{ episodeId: string; asked: number }>('POST', `/api/episodes/${encodeURIComponent(id)}/suggest`, input),
  /** Watch and approve (V5): everything the page shows and sends at Gate 2. */
  final: (id: string) => request<import('@docengine/core').EpisodeFinalView>('GET', `/api/episodes/${encodeURIComponent(id)}/final`),
  /** Gate 2: approve (the picked title and thumbnail, the privacy and date) or "Not this one" (what is wrong and where). A 409 or 400 says why not. */
  decideFinal: (id: string, input: import('@docengine/core').EpisodeFinalDecisionInput) =>
    request<{ decision: { ownerDecision?: import('@docengine/core').DecisionRef | null }; final: import('@docengine/core').EpisodeFinalView }>('POST', `/api/episodes/${encodeURIComponent(id)}/final`, input),
  /** "Make one story first" (PILOT-SAFE-1): the first story at either stop (its script, the names, the finished story, the notes). */
  firstStory: (id: string) => request<import('@docengine/core').EpisodeFirstStoryView>('GET', `/api/episodes/${encodeURIComponent(id)}/first-story`),
  /** One name of the first story's script, voiced in the channel's voice (priced before the call; a 409 says why not). */
  sampleTerm: (id: string, input: import('@docengine/core').FirstStoryTermSampleInput) =>
    request<{ term: string; url: string; mock: boolean; usd: number; reused: boolean }>('POST', `/api/episodes/${encodeURIComponent(id)}/first-story/terms/sample`, input),
  /** Making's Out tab: the episodes going out next and the ones out. Empty while episodes are switched off. */
  out: async (): Promise<import('@docengine/core').EpisodesOutView> => {
    try {
      return await request<import('@docengine/core').EpisodesOutView>('GET', '/api/episodes/out');
    } catch (err) {
      if (episodesOff(err)) return { next: [], out: [] };
      throw err;
    }
  },
  /** Watch and approve: YouTube asked again whether the channel's account can take the video (KI-989). It only looks. */
  checkAccount: (id: string) => request<import('@docengine/core').EpisodeAccountCheckView>('POST', `/api/episodes/${encodeURIComponent(id)}/final/account`, {}),
};

/** The channel's topic ideas (TOPICS-1). Readiness carries the stored ones; this makes a fresh set now. */
export const topicIdeasApi = {
  /** "Fresh ideas": a new set made now, replacing the stored one. 409 while one is being made; 503 when none could be made. */
  fresh: (ref: string) => request<import('@docengine/core').TopicIdeasFreshView>('POST', `/api/channels/${encodeURIComponent(ref)}/topic-ideas`, {}),
};

/** V4: what an episode's page plays while it is made. */
export const episodeMediaApi = {
  /**
   * The narration timeline a story's animation was timed on (GET /api/voice/assemblies/:id/timeline, the URL the
   * episode's page gives): its words, on the narration's clock, are the animation's captions.
   */
  timeline: (url: string) => request<import('@docengine/core').NarrationTimelineView>('GET', url),
};

/**
 * The learning loop's capture (LEARN-0, docs/design/LEARNING_LOOP.md §3.4): the "Why?" row's answer to a decision
 * just made (chips, a line, or a skip; never needed, never blocking), and the owner's word on a sample.
 */
export const decisionsApi = {
  reason: (id: string, input: import('@docengine/core').DecisionReasonInput) => request<import('@docengine/core').OwnerDecision>('PATCH', `/api/decisions/${encodeURIComponent(id)}/reason`, input),
  sampleNote: (ref: string, input: import('@docengine/core').SampleNoteInput) =>
    request<{ noteId: string; ownerDecision: import('@docengine/core').DecisionRef | null }>('POST', `/api/channels/${encodeURIComponent(ref)}/sample/notes`, input),
};
