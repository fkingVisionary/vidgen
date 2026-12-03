-- Commissioning from the channel's profile: an idea's band and the hard failures flagged for it; an idea the
-- commissioning rejects is kept with its reason (REJECTED), never waiting for a person. Additive only.
ALTER TYPE "IdeaStatus" ADD VALUE 'REJECTED';

ALTER TABLE "channel_ideas" ADD COLUMN "band" TEXT;
ALTER TABLE "channel_ideas" ADD COLUMN "hard_failures" JSONB NOT NULL DEFAULT '[]';

ALTER TABLE "idea_batches" ADD COLUMN "rejected" INTEGER NOT NULL DEFAULT 0;
