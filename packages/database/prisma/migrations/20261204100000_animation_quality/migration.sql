-- Animation Engine Revision 2: the quality system (additive).
-- Cast items are reused only when APPROVED (they passed the asset QA); REJECTED items failed it.
ALTER TYPE "CastAssetStatus" ADD VALUE IF NOT EXISTS 'REJECTED';

ALTER TABLE "cast_characters" ADD COLUMN IF NOT EXISTS "costume" TEXT;
ALTER TABLE "cast_characters" ADD COLUMN IF NOT EXISTS "features" TEXT;
ALTER TABLE "cast_characters" ADD COLUMN IF NOT EXISTS "qa" JSONB;
ALTER TABLE "cast_poses" ADD COLUMN IF NOT EXISTS "qa" JSONB;
ALTER TABLE "cast_props" ADD COLUMN IF NOT EXISTS "qa" JSONB;
ALTER TABLE "cast_sets" ADD COLUMN IF NOT EXISTS "qa" JSONB;

-- One-off data migration (idempotent): every cast item of the history-economics channel was generated without
-- style anchors or QA (bare blobs, merged group sprites, dark backgrounds): retire them all, so the next render
-- regenerates what it needs with the anchors and the QA. Nothing is deleted (old renders keep their assets).
UPDATE "cast_poses" SET "status" = 'RETIRED', "updated_at" = now()
  WHERE "status" <> 'RETIRED'
    AND "character_id" IN (SELECT c."id" FROM "cast_characters" c JOIN "channels" ch ON ch."id" = c."channel_id" WHERE ch."slug" = 'history-economics');
UPDATE "cast_characters" SET "status" = 'RETIRED', "updated_at" = now()
  WHERE "status" <> 'RETIRED' AND "channel_id" IN (SELECT "id" FROM "channels" WHERE "slug" = 'history-economics');
UPDATE "cast_props" SET "status" = 'RETIRED', "updated_at" = now()
  WHERE "status" <> 'RETIRED' AND "channel_id" IN (SELECT "id" FROM "channels" WHERE "slug" = 'history-economics');
UPDATE "cast_sets" SET "status" = 'RETIRED', "updated_at" = now()
  WHERE "status" <> 'RETIRED' AND "channel_id" IN (SELECT "id" FROM "channels" WHERE "slug" = 'history-economics');
