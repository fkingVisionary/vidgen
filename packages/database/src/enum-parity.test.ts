import * as core from '@docengine/core';
import { describe, expect, it } from 'vitest';
import * as prismaEnums from './generated/prisma/enums.ts';

/**
 * The database enums (schema.prisma) and the domain enums (packages/core) are
 * declared separately — the dashboard must not import Prisma. This test makes
 * any drift between them a build failure.
 */
const PAIRS: Record<string, readonly string[]> = {
  ProjectStatus: core.PROJECT_STATUSES,
  JobType: core.JOB_TYPES,
  JobStatus: core.JOB_STATUSES,
  ApprovalGate: core.APPROVAL_GATES,
  ApprovalDecision: core.APPROVAL_DECISIONS,
  ArtifactStatus: core.ARTIFACT_STATUSES,
  SourceType: core.SOURCE_TYPES,
  ClaimVerdict: core.CLAIM_VERDICTS,
  ConfidenceLevel: core.CONFIDENCE_LEVELS,
  ClaimType: core.CLAIM_TYPES,
  CitationStance: core.CITATION_STANCES,
  VisualType: core.VISUAL_TYPES,
  ShotType: core.SHOT_TYPES,
  CameraMotion: core.CAMERA_MOTIONS,
  ShotStatus: core.SHOT_STATUSES,
  InfographicType: core.INFOGRAPHIC_TYPES,
  AssetKind: core.ASSET_KINDS,
  RenderStatus: core.RENDER_STATUSES,
  ProviderKind: core.PROVIDER_KINDS,
  ProviderCallStatus: core.PROVIDER_CALL_STATUSES,
  LanguageVersionStatus: core.LANGUAGE_VERSION_STATUSES,
  RetrievalStatus: core.RETRIEVAL_STATUSES,
  ClaimImportance: core.CLAIM_IMPORTANCES,
  CitationBasis: core.CITATION_BASES,
  CostBasis: core.COST_BASES,
  StoryType: core.STORY_TYPES,
  HistoricalStatus: core.HISTORICAL_STATUSES,
  CandidateStatus: core.CANDIDATE_STATUSES,
  CandidatePriority: core.CANDIDATE_PRIORITIES,
  NarrativeMode: core.NARRATIVE_MODES,
  ReconstructionLevel: core.RECONSTRUCTION_LEVELS,
  ContentFormat: core.CONTENT_FORMATS,
  OpportunityStatus: core.OPPORTUNITY_STATUSES,
  ScriptBlockClass: core.SCRIPT_BLOCK_CLASSES,
  SectionReviewStatus: core.SECTION_REVIEW_STATUSES,
  VoiceRunKind: core.VOICE_RUN_KINDS,
  VoiceGenerationStatus: core.VOICE_GENERATION_STATUSES,
  PerformanceStrategy: core.PERFORMANCE_STRATEGIES,
  PronunciationStatus: core.PRONUNCIATION_STATUSES,
  PronunciationMethod: core.PRONUNCIATION_METHODS,
  WritingExampleStatus: core.WRITING_EXAMPLE_STATUSES,
  StoryboardStatus: core.STORYBOARD_STATUSES,
  VisualTreatment: core.VISUAL_TREATMENTS,
  ProductionMethod: core.PRODUCTION_METHODS,
  TimingRelation: core.TIMING_RELATIONS,
  ContinuityKind: core.CONTINUITY_KINDS,
  StoryboardScope: core.STORYBOARD_SCOPES,
  StoryboardDecisionKind: core.STORYBOARD_DECISIONS,
  ShotClaimRole: core.SHOT_CLAIM_ROLES,
  ChannelStatus: core.CHANNEL_STATUSES,
  ReviewNoteStatus: core.REVIEW_NOTE_STATUSES,
  CastBasis: core.CAST_BASES,
  CastAssetStatus: core.CAST_ASSET_STATUSES,
  MusicSource: core.MUSIC_SOURCES,
  MusicTone: core.MUSIC_TONES,
  MusicClaimStatus: core.MUSIC_CLAIM_STATUSES,
  AnimationRenderStatus: core.ANIMATION_RENDER_STATUSES,
  AutonomyLevel: core.AUTONOMY_LEVELS,
  JudgeGate: core.JUDGE_GATES,
  IdeaStatus: core.IDEA_STATUSES,
  JudgeVerdict: core.JUDGE_VERDICTS,
  ProjectKind: core.PROJECT_KINDS,
  EpisodeStatus: core.EPISODE_STATUSES,
  EpisodeCandidateStatus: core.EPISODE_CANDIDATE_STATUSES,
  CommissioningStage: core.COMMISSIONING_STAGES,
  CommissioningOutcome: core.COMMISSIONING_OUTCOMES,
  EpisodeSegmentRole: core.EPISODE_SEGMENT_ROLES,
  EpisodeSegmentStatus: core.EPISODE_SEGMENT_STATUSES,
  EpisodeCutStatus: core.EPISODE_CUT_STATUSES,
  OwnerDecisionKind: core.DECISION_KINDS,
  OwnerDecisionStage: core.DECISION_STAGES,
  OwnerDecisionAgreement: core.DECISION_AGREEMENTS,
  OwnerDecisionReasonAsked: core.REASON_ASKED,
};

describe('Prisma enums ↔ core enums', () => {
  it.each(Object.entries(PAIRS))('%s matches exactly (values and order)', (name, coreValues) => {
    const prismaEnum = (prismaEnums as Record<string, Record<string, string>>)[name];
    expect(prismaEnum, `enum ${name} missing from schema.prisma`).toBeDefined();
    expect(Object.values(prismaEnum!)).toEqual([...coreValues]);
  });

  it('has no Prisma enum without a core counterpart', () => {
    const prismaNames = Object.keys(prismaEnums).filter((k) => typeof (prismaEnums as Record<string, unknown>)[k] === 'object');
    expect(prismaNames.sort()).toEqual(Object.keys(PAIRS).sort());
  });
});
