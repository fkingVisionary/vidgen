-- Animation Engine Phase 1: the ANIMATION_RENDER side job and its renders. Additive only: a new JobType value, a new
-- enum and the animation_renders table. Every existing row and value is unchanged.
-- AlterEnum
ALTER TYPE "JobType" ADD VALUE 'ANIMATION_RENDER' AFTER 'STORYBOARD_PREVIEW';

-- CreateEnum
CREATE TYPE "AnimationRenderStatus" AS ENUM ('QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED');

-- CreateTable
CREATE TABLE "animation_renders" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "storyboard_id" UUID NOT NULL,
    "storyboard_version" INTEGER NOT NULL,
    "voice_assembly_id" UUID,
    "status" "AnimationRenderStatus" NOT NULL DEFAULT 'QUEUED',
    "job_id" UUID,
    "spec" JSONB,
    "report" JSONB,
    "asset_id" UUID,
    "estimated_cost_usd" DECIMAL(14,6),
    "max_cost_usd" DECIMAL(14,6) NOT NULL,
    "cost_usd" DECIMAL(14,6),
    "checks_passed" BOOLEAN,
    "error" TEXT,
    "created_by" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_at" TIMESTAMPTZ(3),
    "finished_at" TIMESTAMPTZ(3),
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "animation_renders_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "animation_renders_project_id_created_at_idx" ON "animation_renders"("project_id", "created_at");

-- CreateIndex
CREATE INDEX "animation_renders_storyboard_id_idx" ON "animation_renders"("storyboard_id");

-- AddForeignKey
ALTER TABLE "animation_renders" ADD CONSTRAINT "animation_renders_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "animation_renders" ADD CONSTRAINT "animation_renders_storyboard_id_fkey" FOREIGN KEY ("storyboard_id") REFERENCES "storyboards"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "animation_renders" ADD CONSTRAINT "animation_renders_voice_assembly_id_fkey" FOREIGN KEY ("voice_assembly_id") REFERENCES "voice_assemblies"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "animation_renders" ADD CONSTRAINT "animation_renders_job_id_fkey" FOREIGN KEY ("job_id") REFERENCES "jobs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "animation_renders" ADD CONSTRAINT "animation_renders_asset_id_fkey" FOREIGN KEY ("asset_id") REFERENCES "media_assets"("id") ON DELETE SET NULL ON UPDATE CASCADE;
