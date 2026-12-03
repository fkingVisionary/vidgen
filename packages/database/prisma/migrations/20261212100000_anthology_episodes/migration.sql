-- Anthology episodes (docs/design/ANTHOLOGY_EPISODES.md §2), part 2 of 2: the new enums, the new tables
-- (episodes, episode_candidates, commissioning_decisions, episode_segments, episode_cuts, catalogue_stories), new
-- nullable or defaulted columns on projects, approvals, qa_reports, video_packages and publications, their indexes and
-- foreign keys, and one partial unique index in raw SQL. Additive only: no DROP, no RENAME, no type change, no NOT NULL
-- column without a default on an existing table. Every existing project reads back as kind FILM.
--
-- episodes.frame_project_id and projects.episode_id point at each other (neither is deferrable): an episode is created
-- by inserting its frame project (episode_id null), then the episode, then setting the frame's episode_id.

-- CreateEnum
CREATE TYPE "ProjectKind" AS ENUM ('FILM', 'EPISODE_STORY', 'EPISODE_FRAME');

-- CreateEnum
CREATE TYPE "EpisodeStatus" AS ENUM ('PITCHING', 'PITCHED', 'DENIED', 'COMMISSIONING', 'SCRIPTING', 'ORDERING', 'NARRATING', 'PRODUCING', 'ASSEMBLING', 'QA', 'AWAITING_APPROVAL', 'APPROVED', 'PUBLISHED', 'REJECTED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "EpisodeCandidateStatus" AS ENUM ('PITCHED', 'RESEARCHING', 'ACCEPTED', 'STANDBY', 'RESERVE', 'REJECTED', 'DROPPED', 'UNUSED');

-- CreateEnum
CREATE TYPE "CommissioningStage" AS ENUM ('PITCH', 'RESEARCH', 'STORY', 'SCRIPT', 'EPISODE', 'FINAL');

-- CreateEnum
CREATE TYPE "CommissioningOutcome" AS ENUM ('ACCEPTED', 'MORE_RESEARCH', 'RESERVE', 'REJECTED');

-- CreateEnum
CREATE TYPE "EpisodeSegmentRole" AS ENUM ('COLD_OPEN', 'INTRO', 'STORY', 'TRANSITION', 'CONCLUSION');

-- CreateEnum
CREATE TYPE "EpisodeSegmentStatus" AS ENUM ('PLANNED', 'RENDERED', 'FAILED', 'SUPERSEDED');

-- CreateEnum
CREATE TYPE "EpisodeCutStatus" AS ENUM ('ASSEMBLING', 'READY', 'REJECTED', 'APPROVED', 'FAILED');

-- AlterTable
ALTER TABLE "approvals" ADD COLUMN     "episode_cut_id" UUID;

-- AlterTable
ALTER TABLE "projects" ADD COLUMN     "archived_at" TIMESTAMPTZ(3),
ADD COLUMN     "autopilot_lease_owner" TEXT,
ADD COLUMN     "autopilot_lease_until" TIMESTAMPTZ(3),
ADD COLUMN     "episode_id" UUID,
ADD COLUMN     "kind" "ProjectKind" NOT NULL DEFAULT 'FILM';

-- AlterTable
ALTER TABLE "publications" ADD COLUMN     "episode_cut_id" UUID;

-- AlterTable
ALTER TABLE "qa_reports" ADD COLUMN     "episode_cut_id" UUID,
ADD COLUMN     "qa_version" TEXT,
ADD COLUMN     "reviewer_model" TEXT;

-- AlterTable
ALTER TABLE "video_packages" ADD COLUMN     "episode_cut_id" UUID,
ADD COLUMN     "schedule_proposal" JSONB;

-- CreateTable
CREATE TABLE "episodes" (
    "id" UUID NOT NULL,
    "channel_id" UUID NOT NULL,
    "channel_guide_id" UUID NOT NULL,
    "format" TEXT NOT NULL DEFAULT 'ANTHOLOGY',
    "frame_project_id" UUID NOT NULL,
    "status" "EpisodeStatus" NOT NULL DEFAULT 'PITCHING',
    "theme" TEXT NOT NULL DEFAULT '',
    "theme_key" TEXT NOT NULL DEFAULT '',
    "logline" TEXT NOT NULL DEFAULT '',
    "why_it_works" TEXT NOT NULL DEFAULT '',
    "stories_target" INTEGER NOT NULL DEFAULT 5,
    "settings" JSONB NOT NULL DEFAULT '{}',
    "story_cap_usd" DECIMAL(14,6) NOT NULL,
    "episode_cap_usd" DECIMAL(14,6) NOT NULL,
    "order_version" INTEGER NOT NULL DEFAULT 0,
    "replacements_used" INTEGER NOT NULL DEFAULT 0,
    "repitches_used" INTEGER NOT NULL DEFAULT 0,
    "hold_reason" TEXT,
    "held_at" TIMESTAMPTZ(3),
    "theme_decided_by" TEXT,
    "theme_decided_at" TIMESTAMPTZ(3),
    "theme_reason" TEXT,
    "lease_owner" TEXT,
    "lease_until" TIMESTAMPTZ(3),
    "created_by" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "episodes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "episode_candidates" (
    "id" UUID NOT NULL,
    "episode_id" UUID NOT NULL,
    "candidate_key" TEXT NOT NULL,
    "story_key" TEXT NOT NULL,
    "status" "EpisodeCandidateStatus" NOT NULL DEFAULT 'PITCHED',
    "title" TEXT NOT NULL,
    "subject_key" TEXT NOT NULL,
    "hook" TEXT NOT NULL,
    "premise" TEXT NOT NULL,
    "angle" TEXT NOT NULL,
    "evidence_notes" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "era" TEXT NOT NULL,
    "region" TEXT NOT NULL,
    "tone" TEXT NOT NULL,
    "new_evidence" TEXT,
    "risks" JSONB NOT NULL DEFAULT '[]',
    "pitch_scores" JSONB NOT NULL,
    "pitch_score" DOUBLE PRECISION NOT NULL,
    "probe" JSONB NOT NULL DEFAULT '{}',
    "rank" INTEGER NOT NULL,
    "project_id" UUID,
    "commission_score" DOUBLE PRECISION,
    "band" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "episode_candidates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "commissioning_decisions" (
    "id" UUID NOT NULL,
    "decision_key" TEXT NOT NULL,
    "channel_id" UUID NOT NULL,
    "episode_id" UUID,
    "candidate_id" UUID,
    "project_id" UUID,
    "story_key" TEXT NOT NULL,
    "story_version" INTEGER,
    "stage" "CommissioningStage" NOT NULL,
    "outcome" "CommissioningOutcome" NOT NULL,
    "scores" JSONB NOT NULL DEFAULT '{}',
    "score" DOUBLE PRECISION,
    "band" TEXT,
    "hard_failures" JSONB NOT NULL DEFAULT '[]',
    "reason" TEXT NOT NULL,
    "evidence" JSONB NOT NULL DEFAULT '{}',
    "resolvable" BOOLEAN NOT NULL,
    "retired" BOOLEAN NOT NULL DEFAULT false,
    "guide_version" INTEGER NOT NULL,
    "judgement_id" UUID,
    "job_id" UUID,
    "decided_by" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "commissioning_decisions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "episode_segments" (
    "id" UUID NOT NULL,
    "episode_id" UUID NOT NULL,
    "order_version" INTEGER NOT NULL,
    "position" INTEGER NOT NULL,
    "role" "EpisodeSegmentRole" NOT NULL,
    "segment_key" TEXT NOT NULL,
    "story_project_id" UUID,
    "candidate_id" UUID,
    "animation_render_id" UUID,
    "scene_key" TEXT,
    "asset_id" UUID,
    "input_hash" TEXT,
    "planned_sec" JSONB NOT NULL,
    "duration_ms" INTEGER,
    "narration_offset_ms" INTEGER,
    "status" "EpisodeSegmentStatus" NOT NULL DEFAULT 'PLANNED',
    "error" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "episode_segments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "episode_cuts" (
    "id" UUID NOT NULL,
    "episode_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "order_version" INTEGER NOT NULL,
    "status" "EpisodeCutStatus" NOT NULL DEFAULT 'ASSEMBLING',
    "manifest" JSONB NOT NULL,
    "manifest_hash" TEXT NOT NULL,
    "assemble_job_id" UUID,
    "asset_id" UUID,
    "srt_asset_id" UUID,
    "vtt_asset_id" UUID,
    "chapters" JSONB NOT NULL DEFAULT '[]',
    "duration_ms" INTEGER,
    "loudness" JSONB,
    "qa_report_id" UUID,
    "final_judgement_id" UUID,
    "rejected_by" TEXT,
    "rejection_reason" TEXT,
    "rejection_target" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMPTZ(3),

    CONSTRAINT "episode_cuts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "catalogue_stories" (
    "id" UUID NOT NULL,
    "channel_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "story_key" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "era" TEXT NOT NULL,
    "region" TEXT NOT NULL,
    "tone" TEXT NOT NULL,
    "dossier_id" UUID NOT NULL,
    "story_id" UUID NOT NULL,
    "script_id" UUID NOT NULL,
    "voice_assembly_id" UUID NOT NULL,
    "storyboard_id" UUID NOT NULL,
    "animation_render_id" UUID NOT NULL,
    "duration_ms" INTEGER NOT NULL,
    "rights" JSONB NOT NULL DEFAULT '{}',
    "qa_status" TEXT NOT NULL DEFAULT 'RENDER_PASSED',
    "original_episode_id" UUID NOT NULL,
    "commission_score" DOUBLE PRECISION NOT NULL,
    "approved_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "withdrawn_at" TIMESTAMPTZ(3),
    "withdrawn_reason" TEXT,

    CONSTRAINT "catalogue_stories_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "episodes_frame_project_id_key" ON "episodes"("frame_project_id");

-- CreateIndex
CREATE INDEX "episodes_channel_id_status_created_at_idx" ON "episodes"("channel_id", "status", "created_at");

-- CreateIndex
CREATE INDEX "episodes_status_lease_until_idx" ON "episodes"("status", "lease_until");

-- CreateIndex
CREATE UNIQUE INDEX "episode_candidates_project_id_key" ON "episode_candidates"("project_id");

-- CreateIndex
CREATE INDEX "episode_candidates_story_key_idx" ON "episode_candidates"("story_key");

-- CreateIndex
CREATE INDEX "episode_candidates_episode_id_status_idx" ON "episode_candidates"("episode_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "episode_candidates_episode_id_candidate_key_key" ON "episode_candidates"("episode_id", "candidate_key");

-- CreateIndex
CREATE UNIQUE INDEX "commissioning_decisions_decision_key_key" ON "commissioning_decisions"("decision_key");

-- CreateIndex
CREATE INDEX "commissioning_decisions_channel_id_story_key_created_at_idx" ON "commissioning_decisions"("channel_id", "story_key", "created_at");

-- CreateIndex
CREATE INDEX "commissioning_decisions_episode_id_created_at_idx" ON "commissioning_decisions"("episode_id", "created_at");

-- CreateIndex
CREATE INDEX "episode_segments_story_project_id_idx" ON "episode_segments"("story_project_id");

-- CreateIndex
CREATE UNIQUE INDEX "episode_segments_episode_id_order_version_segment_key_key" ON "episode_segments"("episode_id", "order_version", "segment_key");

-- CreateIndex
CREATE UNIQUE INDEX "episode_segments_episode_id_order_version_position_key" ON "episode_segments"("episode_id", "order_version", "position");

-- CreateIndex
CREATE INDEX "episode_cuts_episode_id_manifest_hash_idx" ON "episode_cuts"("episode_id", "manifest_hash");

-- CreateIndex
CREATE UNIQUE INDEX "episode_cuts_episode_id_version_key" ON "episode_cuts"("episode_id", "version");

-- CreateIndex
CREATE UNIQUE INDEX "catalogue_stories_project_id_key" ON "catalogue_stories"("project_id");

-- CreateIndex
CREATE INDEX "catalogue_stories_channel_id_qa_status_idx" ON "catalogue_stories"("channel_id", "qa_status");

-- CreateIndex
CREATE INDEX "catalogue_stories_story_key_idx" ON "catalogue_stories"("story_key");

-- CreateIndex
CREATE INDEX "projects_episode_id_idx" ON "projects"("episode_id");

-- CreateIndex
CREATE INDEX "projects_kind_archived_at_idx" ON "projects"("kind", "archived_at");

-- CreateIndex
CREATE UNIQUE INDEX "qa_reports_episode_cut_id_qa_version_key" ON "qa_reports"("episode_cut_id", "qa_version");

-- CreateIndex
CREATE INDEX "approvals_episode_cut_id_idx" ON "approvals"("episode_cut_id");

-- CreateIndex
CREATE INDEX "publications_episode_cut_id_idx" ON "publications"("episode_cut_id");

-- CreateIndex
CREATE INDEX "video_packages_episode_cut_id_idx" ON "video_packages"("episode_cut_id");

-- AddForeignKey
ALTER TABLE "projects" ADD CONSTRAINT "projects_episode_id_fkey" FOREIGN KEY ("episode_id") REFERENCES "episodes"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approvals" ADD CONSTRAINT "approvals_episode_cut_id_fkey" FOREIGN KEY ("episode_cut_id") REFERENCES "episode_cuts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "episodes" ADD CONSTRAINT "episodes_channel_id_fkey" FOREIGN KEY ("channel_id") REFERENCES "channels"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "episodes" ADD CONSTRAINT "episodes_channel_guide_id_fkey" FOREIGN KEY ("channel_guide_id") REFERENCES "channel_style_guides"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "episodes" ADD CONSTRAINT "episodes_frame_project_id_fkey" FOREIGN KEY ("frame_project_id") REFERENCES "projects"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "episode_candidates" ADD CONSTRAINT "episode_candidates_episode_id_fkey" FOREIGN KEY ("episode_id") REFERENCES "episodes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "episode_candidates" ADD CONSTRAINT "episode_candidates_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commissioning_decisions" ADD CONSTRAINT "commissioning_decisions_channel_id_fkey" FOREIGN KEY ("channel_id") REFERENCES "channels"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commissioning_decisions" ADD CONSTRAINT "commissioning_decisions_episode_id_fkey" FOREIGN KEY ("episode_id") REFERENCES "episodes"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commissioning_decisions" ADD CONSTRAINT "commissioning_decisions_judgement_id_fkey" FOREIGN KEY ("judgement_id") REFERENCES "judgements"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commissioning_decisions" ADD CONSTRAINT "commissioning_decisions_job_id_fkey" FOREIGN KEY ("job_id") REFERENCES "jobs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "episode_segments" ADD CONSTRAINT "episode_segments_episode_id_fkey" FOREIGN KEY ("episode_id") REFERENCES "episodes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "episode_segments" ADD CONSTRAINT "episode_segments_story_project_id_fkey" FOREIGN KEY ("story_project_id") REFERENCES "projects"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "episode_segments" ADD CONSTRAINT "episode_segments_animation_render_id_fkey" FOREIGN KEY ("animation_render_id") REFERENCES "animation_renders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "episode_segments" ADD CONSTRAINT "episode_segments_asset_id_fkey" FOREIGN KEY ("asset_id") REFERENCES "media_assets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "episode_cuts" ADD CONSTRAINT "episode_cuts_episode_id_fkey" FOREIGN KEY ("episode_id") REFERENCES "episodes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "episode_cuts" ADD CONSTRAINT "episode_cuts_asset_id_fkey" FOREIGN KEY ("asset_id") REFERENCES "media_assets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- At most one open pitch per channel (the schema cannot express a partial index: schema.prisma declares it as a comment
-- and the drift checks exclude it by name).
CREATE UNIQUE INDEX "episodes_one_open_pitch" ON "episodes"("channel_id") WHERE "status" IN ('PITCHING', 'PITCHED');
