-- The learning loop's capture (LEARN-0; docs/design/LEARNING_LOOP.md §3, Phase 0). Additive only: four new enum types
-- and one new table; no existing column changes.
--
-- owner_decisions: one row per owner decision, mirroring a durable fact (source_key, unique: a second write is a
-- no-op), with the Judge's verdict at the time (judgement_id and a copy in judge), what the machine proposed, the
-- owner's choice, the agreement computed by code, and an optional reason (chips and words). No foreign keys: a record
-- outlives the rows it mirrors. The reconciler (modules/learning/src/reconcile.ts) writes any record a decision path
-- missed, and backfills the decisions made before this migration.
-- CreateEnum
CREATE TYPE "OwnerDecisionKind" AS ENUM ('GATE1_PICK', 'GATE1_NOT_PICKED', 'GATE1_STRIKE', 'GATE1_DENY', 'IDEA_DECISION', 'HOLD_ANSWER', 'PRONUNCIATION', 'GATE2_APPROVE', 'GATE2_REJECT', 'TITLE_PICK', 'THUMBNAIL_PICK', 'STAGE_GATE', 'STORYBOARD_DECISION', 'SHOT_DECISION', 'SCRIPT_EDIT', 'SECTION_REVIEW', 'TAKE_DECISION', 'NOTE', 'EXAMPLE_DECISION', 'RULE_DECISION', 'SUGGESTION_DECISION', 'CANCEL');

-- CreateEnum
CREATE TYPE "OwnerDecisionStage" AS ENUM ('DISCOVER', 'GATE_1', 'RESEARCH', 'EVALUATE', 'COMMISSION', 'SCRIPT', 'SCRIPT_QA', 'NARRATE', 'PLAN_VISUALS', 'GENERATE_VISUALS', 'EDIT', 'RENDER', 'INDEPENDENT_QA', 'PACKAGE', 'GATE_2', 'PUBLISH', 'SAMPLE', 'LIBRARY');

-- CreateEnum
CREATE TYPE "OwnerDecisionAgreement" AS ENUM ('AGREE', 'OWNER_KEPT', 'OWNER_REJECTED', 'NONE');

-- CreateEnum
CREATE TYPE "OwnerDecisionReasonAsked" AS ENUM ('ASKED', 'SKIPPED', 'REQUIRED', 'NOT_ASKED');

-- CreateTable
CREATE TABLE "owner_decisions" (
    "id" UUID NOT NULL,
    "source_key" TEXT NOT NULL,
    "channel_id" UUID,
    "episode_id" UUID,
    "project_id" UUID,
    "stage" "OwnerDecisionStage" NOT NULL,
    "kind" "OwnerDecisionKind" NOT NULL,
    "artifact_kind" TEXT,
    "artifact_id" TEXT,
    "artifact_version" INTEGER,
    "guide_version" INTEGER,
    "judgement_id" UUID,
    "judge" JSONB,
    "machine" JSONB,
    "choice" JSONB NOT NULL,
    "agreement" "OwnerDecisionAgreement" NOT NULL DEFAULT 'NONE',
    "reason" TEXT,
    "reason_tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "reason_asked" "OwnerDecisionReasonAsked" NOT NULL DEFAULT 'NOT_ASKED',
    "actor" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL,
    "reason_at" TIMESTAMPTZ(3),
    "mock" BOOLEAN NOT NULL DEFAULT false,
    "recorded_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "owner_decisions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "owner_decisions_source_key_key" ON "owner_decisions"("source_key");

-- CreateIndex
CREATE INDEX "owner_decisions_channel_id_created_at_idx" ON "owner_decisions"("channel_id", "created_at");

-- CreateIndex
CREATE INDEX "owner_decisions_episode_id_created_at_idx" ON "owner_decisions"("episode_id", "created_at");

-- CreateIndex
CREATE INDEX "owner_decisions_project_id_created_at_idx" ON "owner_decisions"("project_id", "created_at");

-- CreateIndex
CREATE INDEX "owner_decisions_actor_reason_asked_created_at_idx" ON "owner_decisions"("actor", "reason_asked", "created_at");

-- CreateIndex
CREATE INDEX "owner_decisions_kind_created_at_idx" ON "owner_decisions"("kind", "created_at");

