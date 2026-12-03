-- The channel guide version whose commissioning scored and banded an idea (its criteria, bar and hard failures), so a
-- rejection can be read against the rules it was made under. Null: an idea pitched before it was kept. Additive only.
ALTER TABLE "channel_ideas" ADD COLUMN "guide_version" INTEGER;
