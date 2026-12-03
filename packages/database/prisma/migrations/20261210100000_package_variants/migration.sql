-- A package's thumbnail variants (one per layout the channel allows), the one the person chose, the layouts not
-- drawn with why, and the pays-off check of its titles and thumbnail words. Additive only.
ALTER TABLE "video_packages" ADD COLUMN "thumbnails" JSONB NOT NULL DEFAULT '[]';
ALTER TABLE "video_packages" ADD COLUMN "chosen_thumbnail" TEXT;
ALTER TABLE "video_packages" ADD COLUMN "skipped_layouts" JSONB NOT NULL DEFAULT '[]';
ALTER TABLE "video_packages" ADD COLUMN "pay_off_check" JSONB;
