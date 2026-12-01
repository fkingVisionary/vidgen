-- Studio: the Ideas agent and Gate 1. Channels get a target length for their long videos.

-- CreateEnum
CREATE TYPE "IdeaStatus" AS ENUM ('PITCHED', 'APPROVED', 'DENIED', 'STARTED', 'EXPIRED');

-- AlterTable
ALTER TABLE "channels" ADD COLUMN     "target_minutes_max" INTEGER NOT NULL DEFAULT 12,
ADD COLUMN     "target_minutes_min" INTEGER NOT NULL DEFAULT 8;

-- CreateTable
CREATE TABLE "channel_ideas" (
    "id" UUID NOT NULL,
    "channel_id" UUID NOT NULL,
    "batch_id" UUID,
    "status" "IdeaStatus" NOT NULL DEFAULT 'PITCHED',
    "title" TEXT NOT NULL,
    "hook" TEXT NOT NULL,
    "premise" TEXT NOT NULL,
    "angle" TEXT NOT NULL,
    "why_now" TEXT,
    "thumbnail" TEXT,
    "evidence_notes" TEXT NOT NULL,
    "risks" JSONB NOT NULL DEFAULT '[]',
    "scores" JSONB NOT NULL,
    "score" DOUBLE PRECISION NOT NULL,
    "target_minutes_min" INTEGER NOT NULL,
    "target_minutes_max" INTEGER NOT NULL,
    "decided_by" TEXT,
    "decided_at" TIMESTAMPTZ(3),
    "reason" TEXT,
    "project_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "channel_ideas_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "idea_batches" (
    "id" UUID NOT NULL,
    "channel_id" UUID NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'RUNNING',
    "requested" INTEGER NOT NULL,
    "pitched" INTEGER NOT NULL DEFAULT 0,
    "duplicates" INTEGER NOT NULL DEFAULT 0,
    "requested_by" TEXT NOT NULL,
    "error" TEXT,
    "provider_call_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMPTZ(3),

    CONSTRAINT "idea_batches_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "channel_ideas_project_id_key" ON "channel_ideas"("project_id");

-- CreateIndex
CREATE INDEX "channel_ideas_channel_id_status_created_at_idx" ON "channel_ideas"("channel_id", "status", "created_at");

-- CreateIndex
CREATE INDEX "idea_batches_channel_id_created_at_idx" ON "idea_batches"("channel_id", "created_at");

-- AddForeignKey
ALTER TABLE "channel_ideas" ADD CONSTRAINT "channel_ideas_channel_id_fkey" FOREIGN KEY ("channel_id") REFERENCES "channels"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "channel_ideas" ADD CONSTRAINT "channel_ideas_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "idea_batches"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "channel_ideas" ADD CONSTRAINT "channel_ideas_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "idea_batches" ADD CONSTRAINT "idea_batches_channel_id_fkey" FOREIGN KEY ("channel_id") REFERENCES "channels"("id") ON DELETE CASCADE ON UPDATE CASCADE;

