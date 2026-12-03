-- Channel profiles (Stage 2A). Additive only: one column on channel_style_guides, two nullable columns on projects.
-- Every guide version carries the channel's profile (identity, formats and commissioning, narrative, voice, visual,
-- brand, thumbnail, production, quality, publishing). '{}' reads as the defaults, which are the History & Economics
-- channel as it was made before profiles existed, so every existing version reads exactly as before.
ALTER TABLE "channel_style_guides" ADD COLUMN "profile" JSONB NOT NULL DEFAULT '{}';

-- A project is pinned to the guide version it was bound to its channel with, and moves to a newer version only when
-- someone adopts it. Null: not pinned (no channel, or bound before pinning existed: it reads the channel's newest).
ALTER TABLE "projects" ADD COLUMN "channel_guide_id" UUID;

-- The project's format, a key of its guide's profile formats. Null: the profile's default format.
ALTER TABLE "projects" ADD COLUMN "format" TEXT;

-- CreateIndex
CREATE INDEX "projects_channel_guide_id_idx" ON "projects"("channel_guide_id");

-- AddForeignKey
ALTER TABLE "projects" ADD CONSTRAINT "projects_channel_guide_id_fkey" FOREIGN KEY ("channel_guide_id") REFERENCES "channel_style_guides"("id") ON DELETE SET NULL ON UPDATE CASCADE;
