-- AlterTable
ALTER TABLE "studio_safety_events" ADD COLUMN     "provider" TEXT;

-- CreateTable
CREATE TABLE "studio_deadlines" (
    "id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "due_at" TIMESTAMPTZ(3) NOT NULL,
    "minutes" INTEGER NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closed_by" UUID,
    "closed_at" TIMESTAMPTZ(3),
    "outcome" TEXT,

    CONSTRAINT "studio_deadlines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "studio_advisory_reviews" (
    "key" TEXT NOT NULL,
    "reviewed_by" UUID NOT NULL,
    "reviewed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "studio_advisory_reviews_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE INDEX "studio_deadlines_closed_at_due_at_idx" ON "studio_deadlines"("closed_at", "due_at");

-- CreateIndex
CREATE INDEX "studio_advisory_reviews_reviewed_at_idx" ON "studio_advisory_reviews"("reviewed_at");

ALTER TABLE "studio_deadlines"
    ADD CONSTRAINT "studio_deadline_bounds" CHECK (char_length(title) BETWEEN 1 AND 80 AND minutes BETWEEN 1 AND 180),
    ADD CONSTRAINT "studio_deadline_outcome" CHECK (
      (closed_at IS NULL AND closed_by IS NULL AND outcome IS NULL) OR
      (closed_at IS NOT NULL AND closed_by IS NOT NULL AND outcome IS NOT NULL AND outcome IN ('finish','remove'))
    );
ALTER TABLE "studio_safety_events" ADD CONSTRAINT "studio_provider_reason"
    CHECK (provider IS NULL OR (reason = 'EMERGENCY' AND provider IN ('voice','storage','image','language','other','readiness')));
