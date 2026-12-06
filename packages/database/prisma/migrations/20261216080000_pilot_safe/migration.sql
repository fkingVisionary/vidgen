-- PILOT-SAFE-1 (SW-040): "Make one story first". Additive only: three new columns on episodes and two new values of
-- the owner decisions' kind; no existing column changes. Sorted after 20261215090000_owner_decisions and before the
-- Shorts agent's 20261216090000_shorts (it ships in the deploy before the pilot).
--
-- episodes.one_story_first: chosen at Gate 1's Start (off for every episode made before it: everything as before).
-- episodes.first_story_project_id: the story the owner read and passed at the first stop ("Looks good"); until "Make
--   the rest" it alone is voiced, storyboarded and rendered before the episode narrates. No foreign key: a story
--   project is never deleted while its episode stands, and the column only names it.
-- episodes.rest_started_at: when the owner watched story 1 and tapped "Make the rest" (null: not yet).

-- AlterTable
ALTER TABLE "episodes" ADD COLUMN "one_story_first" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "episodes" ADD COLUMN "first_story_project_id" UUID;
ALTER TABLE "episodes" ADD COLUMN "rest_started_at" TIMESTAMPTZ(3);

-- AlterEnum
ALTER TYPE "OwnerDecisionKind" ADD VALUE IF NOT EXISTS 'FIRST_STORY_SCRIPT';
ALTER TYPE "OwnerDecisionKind" ADD VALUE IF NOT EXISTS 'FIRST_STORY_WATCH';
