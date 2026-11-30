-- Studio core (STUDIO_PLAN §4): channel autonomy levels and the Judge's judgements. Additive only: three new enums,
-- two channel columns (autonomy_level defaults to L0, so every existing channel and its projects keep today's
-- all-human gates until a person changes it; voice_profile_family_id is null) and the empty judgements table.
-- Every existing row and value is unchanged.
-- CreateEnum
CREATE TYPE "AutonomyLevel" AS ENUM ('L0', 'L1', 'L2', 'L3');

-- CreateEnum
CREATE TYPE "JudgeGate" AS ENUM ('RESEARCH', 'STORY_SELECTION', 'STORY', 'SCRIPT', 'VOICE', 'STORYBOARD');

-- CreateEnum
CREATE TYPE "JudgeVerdict" AS ENUM ('PASS', 'SEND_BACK', 'ESCALATE');

-- AlterTable
ALTER TABLE "channels" ADD COLUMN     "autonomy_level" "AutonomyLevel" NOT NULL DEFAULT 'L0',
ADD COLUMN     "voice_profile_family_id" UUID;

-- CreateTable
CREATE TABLE "judgements" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "gate" "JudgeGate" NOT NULL,
    "artifact_kind" TEXT NOT NULL,
    "artifact_id" UUID NOT NULL,
    "artifact_version" INTEGER,
    "verdict" "JudgeVerdict" NOT NULL,
    "summary" TEXT NOT NULL,
    "score" DOUBLE PRECISION,
    "scores" JSONB NOT NULL DEFAULT '[]',
    "fixes" JSONB NOT NULL DEFAULT '[]',
    "risks" JSONB NOT NULL DEFAULT '[]',
    "precheck" BOOLEAN NOT NULL DEFAULT false,
    "rubric_version" TEXT NOT NULL,
    "rubric" JSONB NOT NULL,
    "model" TEXT,
    "cost_usd" DECIMAL(14,6),
    "provider_call_id" UUID,
    "autonomy_level" "AutonomyLevel" NOT NULL,
    "advisory" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "judgements_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "judgements_project_id_created_at_idx" ON "judgements"("project_id", "created_at");

-- CreateIndex
CREATE INDEX "judgements_project_id_gate_artifact_id_idx" ON "judgements"("project_id", "gate", "artifact_id");

-- AddForeignKey
ALTER TABLE "channels" ADD CONSTRAINT "channels_voice_profile_family_id_fkey" FOREIGN KEY ("voice_profile_family_id") REFERENCES "voice_profile_families"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "judgements" ADD CONSTRAINT "judgements_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "judgements" ADD CONSTRAINT "judgements_provider_call_id_fkey" FOREIGN KEY ("provider_call_id") REFERENCES "provider_calls"("id") ON DELETE SET NULL ON UPDATE CASCADE;

